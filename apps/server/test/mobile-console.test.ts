import { runInNewContext } from 'node:vm';
import { load } from 'cheerio';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mobileConsoleScript } from '../src/services/mobile-console';

// Execute the actual gateway response without a DOM dependency in the server.
class Node extends EventTarget {
  hidden = false;
  classList = { toggle: vi.fn() };
  textContent = '';
  children: Node[] = [];
  parent?: Node;
  onclick = () => {};
  focus = vi.fn();
  setAttribute = vi.fn();
  append(...items: (Node | string)[]) {
    for (const item of items) {
      if (typeof item === 'string') this.textContent += item;
      else {
        item.parent = this;
        this.children.push(item);
      }
    }
  }
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter(item => item !== this);
  }
}

function mount(remaining = 600_000, language = 'en') {
  const elements = new Map<string, Node>();
  const el = (id: string) => elements.get(id)!;
  const root = Object.assign(new Node(), { getElementById: el, innerHTML: '' });
  Object.defineProperty(root, 'innerHTML', { set(html: string) {
    const $ = load(html);
    $('[id]').each((_, node) => {
      elements.set($(node).attr('id')!, Object.assign(new Node(), {
        textContent: $(node).text(), hidden: $(node).is('[hidden]'),
      }));
    });
  } });
  const host = Object.assign(new Node(), { attachShadow: vi.fn(() => root) });
  const document = Object.assign(new EventTarget(), {
    documentElement: new Node(), hidden: false, baseURI: 'https://different.example/path/',
    currentScript: { dataset: { remaining, expires: Date.now() + remaining, version: '7' } },
    createElement: vi.fn().mockReturnValueOnce(host).mockImplementation(() => new Node()),
  });
  const location = { origin: 'https://preview.example', replace: vi.fn() };
  const fetch = vi.fn().mockResolvedValue({ status: 204 });
  const window = Object.assign(new EventTarget(), { fetch, clearInterval, setInterval, clearTimeout, setTimeout });
  const console = { log: vi.fn(), warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() };
  class XHR extends EventTarget {
    status = 200;
    open(_method: string, _url: string) {}
    send(_body: unknown) { this.dispatchEvent(new Event('loadend')); }
  }
  const native = { log: console.log, open: XHR.prototype.open, send: XHR.prototype.send };
  runInNewContext(mobileConsoleScript(), {
    document, window, console, location, performance, Date, Error, URL, Request, AbortController,
    navigator: { language }, Element: Node, XMLHttpRequest: XHR,
  });
  const rows = () => el('list').children.filter(row => !row.hidden).map(row => row.textContent);
  return { window, console, location, document, host, el, fetch, XHR, native, rows };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('isolated mobile console', () => {
  it('captures before app startup and filters errors without evaluating markup or inspecting objects', () => {
    const { window, console, el, rows, fetch, host, native } = mount(600_000, 'zh-CN');
    expect(el('open').textContent).toContain('调试中');
    expect(el('version').textContent).toBe('V7');
    expect(host.attachShadow).toHaveBeenCalledWith({ mode: 'closed' });
    const read = vi.fn();
    const value = Object.defineProperty({}, 'contents', { get: read });
    console.log('started', value, 42);
    console.warn('user@example.com /users/alex?value=private');
    console.error('<img src=x> Bearer abc');
    console.log('<b>text</b>');
    window.dispatchEvent(Object.assign(new Event('error'), {
      message: 'Missing stock', filename: '/app.js?private', lineno: 15, colno: 2,
    }));
    window.dispatchEvent(Object.assign(new Event('unhandledrejection'), { reason: Error('Network failed') }));
    expect(native.log.mock.calls[0][1]).toBe(value);
    expect(read).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    el('open').onclick();
    expect(rows().join(' ')).toContain('started {…} 42');
    expect(rows().join(' ')).toContain('<b>text</b>');
    expect(rows().join(' ')).not.toMatch(/alex|example|private|abc|Bearer/);
    expect(el('number').textContent).toBe('3');
    el('error').onclick();
    expect(rows()).toEqual(['ERROR  […]', 'ERROR  Missing stock  /app.js:15:2', 'PROMISE  Network failed']);
    el('clear').onclick();
    expect(el('number').textContent).toBe('0');
    expect(rows()).toEqual([]);
    el('all').onclick();
    for (let i = 0; i < 120; i++) console.log(i);
    expect(rows()).toHaveLength(100);
    expect(rows()[0]).toBe('LOG  20');
  });

  it('keeps app response and rejection semantics while showing only HTTP metadata', async () => {
    const { window, fetch, rows, XHR, el } = mount();
    const response = { status: 404, get body(): never { throw new Error('must not read'); } };
    const failure = Error('failure');
    fetch.mockResolvedValueOnce(response).mockRejectedValueOnce(failure);
    const result = window.fetch('/assets/stock.json?private#page');
    vi.advanceTimersByTime(75);
    expect(await result).toBe(response);
    await expect(window.fetch('https://private.example/auth/secret', { method: 'POST' })).rejects.toBe(failure);
    const xhr = new XHR();
    xhr.open('PUT', '/catalog/items#private');
    xhr.send('private');
    el('network').onclick();
    expect(rows()).toEqual([
      'GET /assets/stock.json  404 · 75 ms', 'POST /auth/:id  Failed · 0 ms', 'PUT /catalog/items  200 · 0 ms',
    ]);
    el('error').onclick();
    expect(rows()).toHaveLength(2);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('never breaks a valid fetch when its options reject metadata inspection', async () => {
    const { window, fetch } = mount();
    const init = new Proxy({}, { getOwnPropertyDescriptor: () => { throw new Error('private'); } });
    await expect(window.fetch('/assets/stock.json', init)).resolves.toEqual({ status: 204 });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('checks the current origin without data, then removes hooks and output on revocation', async () => {
    const { document, console, location, window, fetch, el, rows, XHR, native } = mount();
    console.log('hello');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(el('clock').textContent).toBe('09:50');
    expect(fetch).toHaveBeenCalledExactlyOnceWith('https://preview.example/__hachime/debug/session', {
      signal: expect.any(AbortSignal), method: 'HEAD', credentials: 'same-origin', mode: 'same-origin', cache: 'no-store',
      redirect: 'error', referrerPolicy: 'no-referrer',
    });
    expect(rows()).toEqual(['LOG  hello']);
    fetch.mockResolvedValueOnce({ status: 404 });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(location.replace).toHaveBeenCalledExactlyOnceWith('https://preview.example/__hachime/debug/ended');
    expect(document.documentElement.children).toHaveLength(0);
    expect(rows()).toEqual([]);
    expect(window.fetch).toBe(fetch);
    expect(console.log).toBe(native.log);
    expect(XHR.prototype.open).toBe(native.open);
    expect(XHR.prototype.send).toBe(native.send);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not let a check from before sleep replace a fresh foreground check', async () => {
    const { host, document, fetch, location } = mount();
    const old = Promise.withResolvers<{ status: number }>();
    fetch.mockReturnValueOnce(old.promise).mockResolvedValueOnce({ status: 404 });
    await vi.advanceTimersByTimeAsync(10_000);
    document.hidden = true;
    document.dispatchEvent(new Event('visibilitychange'));
    document.hidden = false;
    document.dispatchEvent(new Event('visibilitychange'));
    old.resolve({ status: 204 });
    await vi.advanceTimersByTimeAsync(0);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[0][1].signal.aborted).toBe(true);
    expect(host.hidden).toBe(true);
    expect(location.replace).toHaveBeenCalledOnce();
  });

  it('keeps the panel hidden until foreground revalidation succeeds and fails closed on timeout', async () => {
    const { host, document, fetch, location } = mount();
    document.hidden = true;
    document.dispatchEvent(new Event('visibilitychange'));
    expect(host.hidden).toBe(true);
    fetch.mockReturnValueOnce(new Promise(() => {}));
    document.hidden = false;
    document.dispatchEvent(new Event('visibilitychange'));
    expect(fetch).toHaveBeenCalledOnce();
    expect(host.hidden).toBe(true);
    await vi.advanceTimersByTimeAsync(5000);
    expect(location.replace).toHaveBeenCalledOnce();
  });

  it('rejects missing lifetime and enforces local expiry even before a scheduled session check', async () => {
    expect(mount(0).location.replace).toHaveBeenCalledOnce();
    const { location, fetch } = mount(3000);
    await vi.advanceTimersByTimeAsync(3000);
    expect(location.replace).toHaveBeenCalledOnce();
    expect(fetch).not.toHaveBeenCalled();
  });
});
