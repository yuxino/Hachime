import type { UploadFolder } from './browser-deploy';

export type EntryIssue = {
  kind: 'missing' | 'source' | 'relative' | 'unreadable' | 'too-large' | 'empty';
  path: string;
  suggestion?: string;
};

const origin = 'https://site.invalid';
const maxIssues = 5;
const external = /^(?:[a-z][a-z0-9+.-]*:|[/\\]{2})/i;

function reference(element: Element) {
  if (element.localName === 'script') {
    const type = element.getAttribute('type')?.trim() || '';
    if (type && !/^(?:module|(?:text|application)\/(?:java|ecma)script)$/i.test(type)) return;
    return element.getAttribute('src')?.trim();
  }
  if (/(?:^|\s)(?:stylesheet|modulepreload)(?:\s|$)/i.test(element.getAttribute('rel') || '')) {
    return element.getAttribute('href')?.trim();
  }
}

function localPath(value: string, base: URL) {
  try {
    const url = new URL(value, base);
    if (url.origin !== origin || url.protocol !== 'https:') return;
    const path = decodeURIComponent(url.pathname.slice(1));
    // The upload API accepts at most 512 characters per decoded file path.
    if (path.length <= 512) return path;
  } catch {
    // An invalid URL or percent escape cannot be compared to a file path.
  }
}

function suggest(path: string, paths: Set<string>) {
  const filename = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
  let match: string | undefined;
  for (const candidate of paths) {
    if (candidate.slice(candidate.lastIndexOf('/') + 1).toLowerCase() !== filename) continue;
    if (match) return;
    match = candidate;
  }
  return match;
}

export async function checkEntry(
  folder: UploadFolder, index: string, routing: 'history' | 'hash' | 'static',
): Promise<EntryIssue[]> {
  const file = folder.files.find(item => item.path === index)?.file;
  if (!file) return [{ kind: 'unreadable', path: index }];
  if (file.size > 256 * 1024) return [{ kind: 'too-large', path: index }];
  try {
    const html = await file.text();
    if (!html.trim()) return [{ kind: 'empty', path: index }];

    // Parse only into inert template contents in a document without a browsing
    // context. Never attach, clone or adopt any of the supplied nodes.
    const template = document.implementation.createHTMLDocument().createElement('template');
    template.innerHTML = html;
    const content = template.content;
    const base = content.querySelector('base[href]')?.getAttribute('href')?.trim() ?? '';
    if (external.test(base)) return [];
    // Resolving every reference against an oversized base multiplies its cost.
    if (base.length > 4096) return [{ kind: 'unreadable', path: index }];
    // The gateway serves the configured entry at / and keeps the URL on history routes.
    const root = new URL(base, origin);
    const deep = new URL(base, origin + '/one/two/three');
    const paths = new Set(folder.files.map(item => item.path));
    const issues: EntryIssue[] = [];
    let relative: EntryIssue | undefined;

    for (const element of content.querySelectorAll('script[src], link[rel][href]')) {
      const value = reference(element);
      if (!value || /^[?#]/.test(value) || external.test(value)) continue;
      const path = localPath(value, root);
      if (!path || issues.some(issue => issue.path === path)) continue;
      if (/\.(?:[cm]?ts|tsx|jsx|vue|svelte)$/i.test(path)) {
        issues.push({ kind: 'source', path });
      } else if (!/\.(?:[cm]?js|css)$/i.test(path)) {
        continue;
      } else if (!paths.has(path)) {
        issues.push({ kind: 'missing', path, suggestion: suggest(path, paths) });
      } else if (!relative && routing === 'history' && localPath(value, deep) !== path) {
        relative = { kind: 'relative', path, suggestion: '/' + path };
      }
      if (issues.length === maxIssues) break;
    }
    if (relative && issues.length < maxIssues) issues.push(relative);
    return issues;
  } catch {
    return [{ kind: 'unreadable', path: index }];
  }
}
