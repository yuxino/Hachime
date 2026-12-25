// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { prepareFolder } from './browser-deploy';
import { checkEntry } from './entry-check';

function folder(html: string, assets: string[] = [], index = 'index.html') {
  const files = [index, ...assets].map((path, i) => Object.defineProperty(
    new File([i ? 'asset' : html], path), 'webkitRelativePath', { value: 'dist/' + path },
  ));
  return prepareFolder(files, index);
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('checks only the configured entry at the gateway root and honors base, encoding and HTML entities', async () => {
  const site = folder(`<!doctype html><html><head><base href="/assets/">
    <link REL="StyleSheet" href="a&amp;b.css?key=private">
    <link rel="modulepreload" href="./%E5%A5%BD.mjs#hash">
    <script type="module" src="app%201.js"></script></head></html>`,
  ['assets/a&b.css', 'assets/好.mjs', 'assets/app 1.js'], 'shell/start.html');
  const reads = site.files.slice(1).map(item => vi.spyOn(item.file, 'text'));
  expect(await checkEntry(site, 'shell/start.html', 'history')).toEqual([]);
  for (const read of reads) expect(read).not.toHaveBeenCalled();
});

it('finds wrong public bases, casing and missing preloads without leaking URL arguments', async () => {
  const site = folder(`<script src="/repo/assets/bundle.js?token=private#key"></script>
    <link rel="modulepreload" href="/repo/assets/bundle.js">
    <link rel="stylesheet" href="/Style.css">
    <link rel="modulepreload" href="/other.js">`,
  ['assets/bundle.js', 'style.css', 'a/other.js', 'b/other.js']);
  expect(await checkEntry(site, 'index.html', 'history')).toEqual([
    { kind: 'missing', path: 'repo/assets/bundle.js', suggestion: 'assets/bundle.js' },
    { kind: 'missing', path: 'Style.css', suggestion: 'style.css' },
    { kind: 'missing', path: 'other.js' },
  ]);
});

it('distinguishes an unbuilt app from a missing bundle', async () => {
  const site = folder('<script type=module src="/src/main.tsx"></script>', ['src/main.tsx']);
  expect(await checkEntry(site, 'index.html', 'history')).toEqual([{ kind: 'source', path: 'src/main.tsx' }]);
});

it('warns once about a relative bundle on nested history routes, including a relative base', async () => {
  const site = folder('<base href="./js/"><script src=app.js></script><script src=main.js></script>',
    ['js/app.js', 'js/main.js']);
  expect(await checkEntry(site, 'index.html', 'history')).toEqual([
    { kind: 'relative', path: 'js/app.js', suggestion: '/js/app.js' },
  ]);
  for (const mode of ['hash', 'static'] as const) expect(await checkEntry(site, 'index.html', mode)).toEqual([]);
});

it('does not run custom elements or scripts, attach nodes, or fetch linked resources', async () => {
  const calls = vi.fn();
  vi.stubGlobal('fetch', calls);
  customElements.define('entry-probe', class extends HTMLElement { constructor() { super(); calls(); } });
  const site = folder(`</template><entry-probe></entry-probe><script>fetch("/probe.js")</script>
    <img src="/probe" onerror="fetch('/error')"><iframe src="/frame"></iframe>
    <link rel=stylesheet href="//cdn.example.test/index.css">
    <script src="https://cdn.example.test/script.js"></script>
    <script src="data:text/javascript,fetch('/inline')"></script>
    <script type="application/json" src="/settings.js"></script>
    <template><link href="/example.css" rel="stylesheet"></template>
    <!-- <script src="/comment.js"></script> -->
    <link href="/favicon.js" rel="icon">`);
  expect(await checkEntry(site, 'index.html', 'history')).toEqual([]);
  expect(document.querySelector('entry-probe')).toBeNull();
  expect(calls).not.toHaveBeenCalled();
});

it('resolves root-relative scripts against an external base and skips malformed URL escapes', async () => {
  const cdn = folder('<base href="https://cdn.example.test/"><script src="/app.js"></script>');
  expect(await checkEntry(cdn, 'index.html', 'history')).toEqual([]);
  const mixed = folder('<script src="/%ff.js"></script><script src="/absent.js"></script>');
  expect(await checkEntry(mixed, 'index.html', 'history')).toEqual([{ kind: 'missing', path: 'absent.js' }]);
});

it('bounds the number of findings and never reads oversized files', async () => {
  const many = folder(Array.from({ length: 100 }, (_, i) => `<script src="/${i}.js"></script>`).join(''));
  expect(await checkEntry(many, 'index.html', 'history')).toHaveLength(5);
  const huge = folder('x'.repeat(256 * 1024 + 1));
  const read = vi.spyOn(huge.files[0].file, 'text');
  expect(await checkEntry(huge, 'index.html', 'history')).toEqual([{ kind: 'too-large', path: 'index.html' }]);
  expect(read).not.toHaveBeenCalled();
  const largeBase = folder(`<base href="/${'a'.repeat(4096)}"><script src="app.js"></script>`);
  expect(await checkEntry(largeBase, 'index.html', 'history')).toEqual([{ kind: 'unreadable', path: 'index.html' }]);
});

it('keeps reports small and still checks references at the entry size limit', async () => {
  const markup = `<script src="/${'a'.repeat(10000)}.js"></script><script src="/late.js"></script>`;
  const site = folder(markup.padStart(256 * 1024));
  expect(await checkEntry(site, 'index.html', 'history')).toEqual([{ kind: 'missing', path: 'late.js' }]);
});

it('distinguishes empty or unreadable input from a clean entry', async () => {
  const site = folder(' \n ');
  expect(await checkEntry(site, 'index.html', 'history')).toEqual([{ kind: 'empty', path: 'index.html' }]);
  vi.spyOn(site.files[0].file, 'text').mockRejectedValue(new Error('removed'));
  expect(await checkEntry(site, 'index.html', 'history')).toEqual([{ kind: 'unreadable', path: 'index.html' }]);
});
