import { redactAnalyticsPath } from '../analytics/privacy';

// Serialized as a standalone classic script. Everything below the entry point
// runs in the isolated preview, before the first application script.
export function mobileConsoleScript(): string {
  return `(${installMobileConsole.toString()})(${redactAnalyticsPath.toString()});`;
}

function installMobileConsole(redact: (path: string) => string) {
  const data = (document.currentScript as HTMLScriptElement | null)?.dataset;
  const lifetime = Number(data?.remaining);
  const base = location.origin + '/__hachime/debug/';
  const leave = () => location.replace(base + 'ended');
  if (!data || !Number.isSafeInteger(Number(data.expires)) || !/^[1-9]\d*$/.test(data.version || '')
    || !Number.isFinite(lifetime) || lifetime <= 0 || lifetime > 600_000) return leave();

  // Phone clocks can differ from the gateway's. Use its remaining duration,
  // and account for both system sleep and local clock adjustments.
  const start = performance.now();
  const opened = Date.now();
  const remaining = () => lifetime - Math.max(performance.now() - start, Date.now() - opened);
  const zh = /^zh/i.test(navigator.language);
  const label = zh ? '调试中' : 'Debug';
  const errors = zh ? '错误' : 'Errors';
  const filters = {
    all: zh ? '全部' : 'All',
    log: zh ? '日志' : 'Logs',
    network: zh ? '请求' : 'Network',
    error: errors,
  };
  type Filter = keyof typeof filters;
  const svg = (path: string) => `<svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg>`;
  const terminal = svg('M4 6l6 6-6 6m9 0h7');
  const host = document.createElement('div');
  const root = host.attachShadow({ mode: 'closed' });
  // Only fixed local UI strings go into the template. All inspected values
  // (even the version) are written as text, never interpreted as markup.
  root.innerHTML = `
    <style>
      :host{all:initial!important;display:block!important;position:fixed!important;inset:0!important;z-index:2147483647!important;pointer-events:none!important}
      :host([hidden]),[hidden]{display:none!important}
      article{position:absolute;right:max(12px,env(safe-area-inset-right));bottom:max(14px,env(safe-area-inset-bottom));direction:ltr;
        pointer-events:auto;font:500 13px/1.5 system-ui,sans-serif;font-variant-numeric:tabular-nums;color-scheme:light;
        -webkit-text-size-adjust:100%;--paper:#fff;--ink:#141413;--soft:#f3f3f0;--line:#e6e6e3;--meta:#62625e;--bad:#b91c1c;--warn:#92540e}
      article.top{bottom:auto;top:max(14px,env(safe-area-inset-top))}
      @media(prefers-color-scheme:dark){article{color-scheme:dark;--paper:#181817;--ink:#f5f5f2;--soft:#292928;--line:#353534;--meta:#b8b8b2;--bad:#ff9292;--warn:#fbbf55}}
      button,header,nav{display:flex;align-items:center}
      button{font:inherit;color:inherit;justify-content:center;cursor:pointer;border:0;background:none;min-width:40px;min-height:42px;
        padding:0 8px;touch-action:manipulation;-webkit-tap-highlight-color:transparent}
      button:active{opacity:.7}button:focus-visible{outline:2px solid currentColor;outline-offset:-4px}
      #open,section{box-shadow:0 8px 30px -6px #0004,0 0 0 1px #8885}
      #open{gap:8px;border-radius:24px;padding:0 12px;background:#171716;color:#fff;font-weight:600}
      #count{display:flex;align-items:center;gap:3px;font-size:12px;color:#d1d1ce;border-left:1px solid #ffffff40;padding-left:8px}
      #count svg{width:15px}#count.bad{color:#ff9999}
      section{border-radius:16px;overflow:hidden;background:var(--paper);color:var(--ink);
        width:min(460px,100vw - 24px - env(safe-area-inset-left) - env(safe-area-inset-right))}
      header{gap:7px;padding:3px 4px 0 14px;font-weight:650}
      #version{color:var(--meta);font-size:12px;font-weight:500;margin-right:auto}
      nav{gap:1px;padding:0 6px;border-bottom:1px solid var(--line)}
      nav button[aria-pressed=true]{box-shadow:inset 0 -2px currentColor;font-weight:650;color:var(--ink)}
      nav button{color:var(--meta);font-size:12px;flex:auto}
      #clear{flex:none}#list{min-height:min(18vh,150px);max-height:min(48vh,380px);max-height:min(48dvh,380px,100dvh - 165px);overflow:auto;overscroll-behavior:contain;
        font:12px/1.6 ui-monospace,SFMono-Regular,Consolas,monospace;user-select:text}
      #list div{display:grid;grid-template-columns:42px 1fr;gap:6px;padding:9px 12px;overflow-wrap:anywhere;border-bottom:1px solid var(--line)}
      time,#empty,footer{color:var(--meta)}
      .bad{color:var(--bad)}.warn{color:var(--warn)}
      #empty{text-align:center;margin:0;padding:32px 0;font:13px system-ui,sans-serif}
      footer{padding:8px 14px;font-size:11px;background:var(--soft)}
    </style>
    <article lang="${zh ? 'zh-CN' : 'en'}">
      <button id="open" aria-controls="panel" aria-expanded="false">${terminal}${label}<span id="clock"></span>
        <span id="count" aria-label="${errors}">${svg('M12 3 2 20h20L12 3zm0 6v4m0 3v.2')}<span id="number">0</span></span>
      </button>
      <section id="panel" aria-label="Hachime ${label}" hidden>
        <header>${terminal}${label}<span id="version"></span><span id="timer"></span>
          <button id="dock" aria-label="${zh ? '切换顶部或底部' : 'Switch top or bottom'}">${svg('M8 7l4-4 4 4m-4-4v18m-4-4 4 4 4-4')}</button>
          <button id="collapse" aria-label="${zh ? '收起' : 'Collapse'}">${svg('M6 6l12 12M18 6 6 18')}</button>
        </header>
        <nav>${Object.entries(filters).map(([key, text]) => `<button id="${key}">${text}</button>`).join('')}
          <button id="clear" aria-label="${zh ? '清空记录' : 'Clear entries'}">${svg('M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15m-8 4v7m4-7v7')}</button>
        </nav>
        <div id="list" tabindex="0"><p id="empty">${zh ? '暂无记录' : 'No entries yet'}</p></div>
        <footer>${zh ? '仅本机显示最近 100 条，刷新后清空' : 'Last 100 entries on this device · Clears on reload'}</footer>
      </section>
    </article>`;
  const el = (id: string) => root.getElementById(id)!;
  el('version').textContent = 'V' + data.version;
  const list = el('list');
  const panel = el('panel');
  const toggle = (expanded: boolean) => {
    el('open').hidden = expanded;
    el('open').setAttribute('aria-expanded', String(expanded));
    panel.hidden = !expanded;
    if (expanded) list.scrollTop = list.scrollHeight;
    el(expanded ? 'collapse' : 'open').focus({ preventScroll: true });
  };
  el('open').onclick = () => toggle(true);
  el('collapse').onclick = () => toggle(false);
  el('dock').onclick = () => root.querySelector('article')!.classList.toggle('top');
  root.addEventListener('click', event => event.stopPropagation());
  root.addEventListener('keydown', event => {
    event.stopPropagation();
    if ((event as KeyboardEvent).key === 'Escape') toggle(false);
  });

  type Row = { node: HTMLElement; group: 'log' | 'network'; failed: boolean };
  const rows: Row[] = [];
  let filter: Filter = 'all';
  let ended = false;
  const visible = (row: Row) => filter === 'all' || filter === row.group || (filter === 'error' && row.failed);
  function summary() {
    const count = rows.filter(row => row.failed).length;
    el('number').textContent = String(count);
    el('count').classList.toggle('bad', count > 0);
    el('empty').hidden = rows.some(visible);
  }
  function select(key: Filter) {
    filter = key;
    for (const id of Object.keys(filters)) el(id).setAttribute('aria-pressed', String(id === key));
    for (const row of rows) row.node.hidden = !visible(row);
    summary();
    list.scrollTop = list.scrollHeight;
  }
  for (const key of Object.keys(filters) as Filter[]) el(key).onclick = () => select(key);
  select('all');
  function clear() {
    for (const row of rows) row.node.remove();
    rows.length = 0;
    summary();
  }
  el('clear').onclick = clear;
  function time(seconds: number) {
    return [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, '0')).join(':');
  }
  function record(group: Row['group'], content: string, failed = false, warn = false) {
    if (ended || remaining() <= 0) return;
    const follow = !panel.hidden && list.scrollHeight - list.scrollTop - list.clientHeight < 16;
    const node = document.createElement('div');
    const stamp = document.createElement('time');
    stamp.textContent = time(Math.floor((performance.now() - start) / 1000));
    node.className = failed ? 'bad' : warn ? 'warn' : '';
    node.append(stamp, content);
    const row = { node, group, failed };
    node.hidden = !visible(row);
    rows.push(row);
    if (rows.length > 100) rows.shift()!.node.remove();
    list.append(node);
    summary();
    if (follow) list.scrollTop = list.scrollHeight;
  }

  function path(raw: unknown) {
    try {
      if (typeof raw === 'string' || raw instanceof URL) {
        const url = new URL(raw, document.baseURI);
        if (/^https?:$/.test(url.protocol)) return redact(url.pathname).slice(0, 180);
      }
    } catch { /* Ignore invalid or non-HTTP resource names. */ }
    return '…';
  }
  function describe(value: unknown): string {
    if (typeof value === 'string') return value.slice(0, 512);
    if (value == null || typeof value === 'number' || typeof value === 'boolean') return String(value);
    // Do not enumerate objects, serialize bodies or execute application getters.
    try {
      if (value instanceof Error) {
        const message = Object.getOwnPropertyDescriptor(value, 'message')?.value;
        if (typeof message === 'string') return message.slice(0, 512);
      }
    } catch { /* Proxies may reject inspection. */ }
    return '{…}';
  }
  function message(args: unknown[]) {
    const text = args.slice(0, 6).map(describe).join(' ');
    if (/(?:bearer|cookie|authorization|token|api[-_]?key|password|secret|session|验证码|密码|密钥)/i.test(text)) return '[…]';
    return text.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ')
      .replace(/(?:https?:\/\/|\/)[^\s"'<>]+/gi, path)
      .replace(/[?#][^\s]*/g, '')
      .replace(/\S+@\S+|[\w-]{28,}|\d{7,}/g, '[…]').slice(0, 320);
  }

  const restore: (() => void)[] = [];
  for (const level of ['log', 'info', 'debug', 'warn', 'error'] as const) {
    const original = console[level];
    const wrap = (...args: unknown[]) => {
      original.apply(console, args);
      record('log', level.toUpperCase() + '  ' + message(args), level === 'error', level === 'warn');
    };
    console[level] = wrap;
    restore.push(() => { if (console[level] === wrap) console[level] = original; });
  }
  function onError(event: ErrorEvent) {
    if (event.target === window) {
      const source = event.filename ? `  ${path(event.filename)}:${event.lineno}:${event.colno}` : '';
      record('log', 'ERROR  ' + message([event.message]) + source, true);
    } else if (event.target instanceof Element) {
      const target = event.target;
      record('network', target.tagName + '  ' + path(target.getAttribute('src') || target.getAttribute('href')), true);
    }
  }
  const rejection = (event: PromiseRejectionEvent) => record('log', 'PROMISE  ' + message([event.reason]), true);
  window.addEventListener('error', onError, true);
  window.addEventListener('unhandledrejection', rejection);

  // Never inspect request headers, request/response bodies, storage or cookies.
  // Preserve rejection behavior so the app still sees its own unhandled errors.
  function request(method: unknown, route: string) {
    const name = typeof method === 'string' && /^[a-z]{1,12}$/i.test(method) ? method.toUpperCase() : 'HTTP';
    const then = performance.now();
    return (status: number) => record('network',
      `${name} ${route}  ${status || (zh ? '失败' : 'Failed')} · ${Math.round(performance.now() - then)} ms`,
      status === 0 || status >= 400);
  }
  const fetch = window.fetch;
  const wrappedFetch: typeof fetch = (...args) => {
    const result = fetch.apply(window, args);
    if (ended) return result;
    const [input, init] = args;
    let done;
    try {
      const req = input instanceof Request ? input : undefined;
      const method = init && Object.getOwnPropertyDescriptor(init, 'method')?.value;
      done = request(method || req?.method || 'GET', path(req?.url || input));
    } catch {
      // A proxy or custom Request may reject inspection. Keep the app's fetch intact.
      return result;
    }
    return result.then(response => {
      done(response.status);
      return response;
    }, error => {
      done(0);
      throw error;
    });
  };
  window.fetch = wrappedFetch;

  const xhr = XMLHttpRequest.prototype;
  const open = xhr.open;
  const send = xhr.send;
  const requests = new WeakMap<XMLHttpRequest, { method: string; path: string }>();
  const wrappedOpen: typeof open = function (this: XMLHttpRequest, method: string, url: string | URL) {
    Reflect.apply(open, this, arguments);
    requests.set(this, { method, path: path(url) });
  };
  const wrappedSend: typeof send = function (this: XMLHttpRequest) {
    const info = requests.get(this);
    if (info) {
      const done = request(info.method, info.path);
      this.addEventListener('loadend', () => done(this.status), { once: true });
    }
    Reflect.apply(send, this, arguments);
  };
  xhr.open = wrappedOpen;
  xhr.send = wrappedSend;

  let checking: AbortController | undefined;
  let timeout: number;
  let nextCheck = start + 10_000;
  function cancelCheck() {
    window.clearTimeout(timeout);
    checking?.abort();
    checking = undefined;
  }
  function stop() {
    if (ended) return;
    ended = true;
    cancelCheck();
    host.remove();
    clear();
    window.clearInterval(clock);
    window.removeEventListener('error', onError, true);
    window.removeEventListener('unhandledrejection', rejection);
    document.removeEventListener('visibilitychange', resume);
    window.removeEventListener('pageshow', show);
    for (const restoreMethod of restore) restoreMethod();
    if (window.fetch === wrappedFetch) window.fetch = fetch;
    if (xhr.open === wrappedOpen) xhr.open = open;
    if (xhr.send === wrappedSend) xhr.send = send;
    leave();
  }
  async function verify() {
    if (remaining() <= 0) return stop();
    if (checking || ended || document.hidden) return;
    const check = new AbortController();
    checking = check;
    nextCheck = performance.now() + 10_000;
    timeout = window.setTimeout(stop, 5000);
    try {
      const response = await fetch.call(window, base + 'session', {
        signal: check.signal, method: 'HEAD', credentials: 'same-origin', mode: 'same-origin', cache: 'no-store',
        redirect: 'error', referrerPolicy: 'no-referrer',
      });
      if (check.signal.aborted) return;
      if (response.status !== 204 || remaining() <= 0) return stop();
      host.hidden = document.hidden;
    } catch {
      if (!check.signal.aborted) stop();
    } finally {
      if (checking === check) {
        window.clearTimeout(timeout);
        checking = undefined;
      }
    }
  }
  function resume() {
    host.hidden = true;
    // A stale response from before suspension must never reveal the panel.
    cancelCheck();
    void verify();
  }
  function show(event: PageTransitionEvent) {
    if (event.persisted) resume();
  }
  function tick() {
    const ms = remaining();
    if (ms <= 0) return stop();
    el('clock').textContent = el('timer').textContent = time(Math.ceil(ms / 1000));
    if (performance.now() >= nextCheck) void verify();
  }
  document.addEventListener('visibilitychange', resume);
  window.addEventListener('pageshow', show);
  host.hidden = document.hidden;
  const clock = window.setInterval(tick, 1000);
  tick();
  if (!ended) document.documentElement.append(host);
}
