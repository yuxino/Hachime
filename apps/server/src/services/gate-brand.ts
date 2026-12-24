import { crc32, inflateSync } from 'node:zlib';

export type GateBrand = {
  theme: 'plain' | 'cat';
  layout: 'card' | 'split';
  accent: string;
  title: string;
  subtitle: string;
  titleEn: string;
  subtitleEn: string;
  logo: string;
};

type AuthMode = 'password' | 'sso';

export const DEFAULT_GATE_BRAND: Readonly<GateBrand> = Object.freeze({
  theme: 'plain', layout: 'card', accent: '#202124',
  title: '', subtitle: '', titleEn: '', subtitleEn: '', logo: '',
});

const PNG_PREFIX = 'data:image/png;base64,';
const PNG_MAGIC = Buffer.from('89504e470d0a1a0a', 'hex');
const PNG_BYTES = 32 * 1024;
const PNG_LIMIT = 512;
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const PNG_DEPTHS: Record<number, number[]> = {
  0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16],
};

function badLogo(): never {
  throw new Error('请使用不超过 32 KiB、宽高不超过 512 像素的静态 PNG 图标');
}

// Validate the compressed image, not just the signature and IHDR. The bounded
// inflate also prevents a small input from expanding beyond the declared rows.
function validatePixels(header: Buffer, compressed: Buffer) {
  const width = header.readUInt32BE(0);
  const height = header.readUInt32BE(4);
  const depth = header[8];
  const type = header[9];
  if (!width || !height || width > PNG_LIMIT || height > PNG_LIMIT
    || !PNG_DEPTHS[type]?.includes(depth) || header[10] || header[11] || header[12] > 1) badLogo();
  // Adam7 passes, or one contiguous image for a non-interlaced PNG.
  const passes = header[12]
    ? [[0,0,8,8], [4,0,8,8], [0,4,4,8], [2,0,4,4], [0,2,2,4], [1,0,2,2], [0,1,1,2]]
    : [[0,0,1,1]];
  const filters: number[] = [];
  let size = 0;
  for (const [x, y, dx, dy] of passes) {
    if (x >= width || y >= height) continue;
    const stride = 1 + Math.ceil(Math.ceil((width - x) / dx) * depth * CHANNELS[type] / 8);
    for (let row = y; row < height; row += dy) {
      filters.push(size);
      size += stride;
    }
  }
  try {
    // Node's zlib types do not overload the return type for info: true.
    const { buffer, engine } = inflateSync(compressed, { maxOutputLength: size, info: true }) as unknown as {
      buffer: Buffer; engine: { bytesWritten: number };
    };
    if (engine.bytesWritten !== compressed.length || buffer.length !== size
      || filters.some(offset => buffer[offset] > 4)) badLogo();
  } catch {
    badLogo();
  }
}

function normalizeLogo(value: unknown): string {
  if (value === '') return '';
  if (typeof value !== 'string' || !value.startsWith(PNG_PREFIX)
    || value.length > PNG_PREFIX.length + Math.ceil(PNG_BYTES / 3) * 4) badLogo();
  const encoded = value.slice(PNG_PREFIX.length);
  const png = Buffer.from(encoded, 'base64');
  if (png.length > PNG_BYTES || png.toString('base64') !== encoded
    || !png.subarray(0, 8).equals(PNG_MAGIC)) badLogo();

  const chunks = [PNG_MAGIC];
  const data: Buffer[] = [];
  let header: Buffer | undefined;
  let palette = 0;
  let transparent = false;
  let dataClosed = false;
  for (let offset = 8; offset + 12 <= png.length;) {
    const length = png.readUInt32BE(offset);
    const end = offset + length + 12;
    if (end > png.length || crc32(png.subarray(offset + 4, end - 4)) !== png.readUInt32BE(end - 4)) badLogo();
    const kind = png.toString('latin1', offset + 4, offset + 8);
    const body = png.subarray(offset + 8, end - 4);
    const chunk = png.subarray(offset, end);
    offset = end;
    if (!header) {
      if (kind !== 'IHDR' || length !== 13) badLogo();
      header = body;
    } else if (kind === 'PLTE') {
      if (data.length || palette || transparent || !length || length > 768 || length % 3
        || header[9] === 0 || header[9] === 4) badLogo();
      palette = length / 3;
      if (header[9] === 3 && palette > 2 ** header[8]) badLogo();
    } else if (kind === 'tRNS') {
      if (data.length || transparent || !length) badLogo();
      if (header[9] === 3 ? length > palette : length !== (header[9] === 0 ? 2 : header[9] === 2 ? 6 : 0)) badLogo();
      transparent = true;
    } else if (kind === 'IDAT') {
      if (dataClosed || (header[9] === 3 && !palette)) badLogo();
      data.push(body);
    } else if (kind === 'IEND') {
      if (length || offset !== png.length || !data.length) badLogo();
      validatePixels(header, Buffer.concat(data));
      return PNG_PREFIX + Buffer.concat([...chunks, chunk]).toString('base64');
    } else {
      // Reject extra critical chunks and animation. Strip all metadata, even
      // when it is a valid EXIF profile or a compressed text attachment.
      if (!/^[a-z][a-zA-Z][A-Z][a-zA-Z]$/.test(kind) || ['acTL', 'fcTL', 'fdAT'].includes(kind)) badLogo();
      if (data.length) dataClosed = true;
      continue;
    }
    chunks.push(chunk);
  }
  return badLogo();
}

function copy(value: unknown, limit: number): string {
  if (typeof value !== 'string' || value.length > limit * 2 || Array.from(value).length > limit
    || /[<>\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069\ud800-\udfff]/u.test(value)) {
    throw new Error('门禁标题限 48 字，说明限 140 字，仅支持纯文本');
  }
  return value.trim();
}

export function normalizeGateBrand(input: unknown): GateBrand {
  if (!input || typeof input !== 'object' || Array.isArray(input)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(input))
    || Object.keys(input).some(key => !Object.prototype.hasOwnProperty.call(DEFAULT_GATE_BRAND, key))) {
    throw new Error('门禁外观设置无效');
  }
  const { theme, layout, accent, title, subtitle, titleEn, subtitleEn, logo } = input as Record<string, unknown>;
  if ((theme !== 'plain' && theme !== 'cat') || (layout !== 'card' && layout !== 'split')
    || typeof accent !== 'string' || !/^#[a-fA-F\d]{6}$/.test(accent)) {
    throw new Error('请检查门禁主题、布局和六位十六进制颜色');
  }
  return {
    theme, layout, accent: accent.toLowerCase(), title: copy(title, 48), subtitle: copy(subtitle, 140),
    titleEn: copy(titleEn, 48), subtitleEn: copy(subtitleEn, 140), logo: normalizeLogo(logo),
  };
}

function safeNonce(nonce: string) {
  if (typeof nonce !== 'string' || !/^[A-Za-z0-9+/_-]{1,128}={0,2}$/.test(nonce)) throw new Error('Invalid gate nonce');
  return nonce;
}

export function gateCsp(nonce: string, auth: AuthMode = 'password') {
  const token = "'nonce-" + safeNonce(nonce) + "'";
  return [
    "default-src 'none'", "base-uri 'none'", "frame-ancestors 'none'", "object-src 'none'",
    "img-src data:", "connect-src 'self'", 'script-src ' + token, 'style-src ' + token,
    auth === 'sso' ? "form-action 'self'" : "form-action 'none'",
  ].join('; ');
}

function onAccent(accent: string) {
  const [r, g, b] = [1, 3, 5].map(i => {
    const c = parseInt(accent.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? '#000' : '#fff';
}

function bilingual(zh: string, en: string) {
  const escape = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return '<span lang="zh-CN">' + escape(zh) + '</span><span lang="en">' + escape(en) + '</span>';
}

function icon(shape: string) {
  return '<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + shape + '</svg>';
}
const lock = icon('<rect x="4.5" y="10" width="15" height="11" rx="3"/><path d="M8 10V7a4 4 0 0 1 8 0v3M12 15v2"/>');
const arrow = icon('<path d="M5 12h14m-6-6 6 6-6 6"/>');
const globe = icon('<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/>');
const eye = icon('<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/><path class="slash" d="M4 4l16 16"/>');

// Inline the Hachime mark so the gate needs no public asset routes.
const cat = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" aria-hidden="true" width="48" height="48">
  <defs>
    <linearGradient id="ink" x1="12" y1="6" x2="50" y2="60" gradientUnits="userSpaceOnUse">
      <stop stop-color="#8376ed"/>
      <stop offset="1" stop-color="#493ba8"/>
    </linearGradient>
  </defs>
  <path fill="url(#ink)" d="M5 26 6 8.7c.2-3.1 3.5-4.7 6-3L23.4 13a47 47 0 0 1 17.2 0L52 5.7c2.5-1.7 5.8-.1 6 3L59 26c1 4.3 2 8.1 2 12.1C61 52 50.5 59 32 59S3 52 3 38.1C3 34 4 30.3 5 26Z"/>
  <path fill="#cfc6ff" d="m12 13 6.2 4.3-6.7 3.5zm40 0-6.2 4.3 6.7 3.5z"/>
  <path fill="none" stroke="#fff" stroke-linecap="round" stroke-linejoin="round" stroke-width="6.5" d="M21 26v19m22-19v19M21 35.5h22"/>
  <path fill="#e8e5ff" d="M32 19c.9 3.6 2.4 5.1 6 6-3.6.9-5.1 2.4-6 6-.9-3.6-2.4-5.1-6-6 3.6-.9 5.1-2.4 6-6Z"/>
</svg>`;

const styles = `
:root {
  color-scheme: light dark;
  --bg:#fafafb;--card:#fff;--pane:#f6f7f8;--line:#dedfe3;--ink:#202124;--sub:#5f636b;
  --focus:#5142bc;--error:#ae2831;--field:#fff;
  font:16px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;
  -webkit-font-smoothing:antialiased;
}
:root.cat {--bg:#f5f4fe;--pane:#eeebff;--line:#e2def4;--ink:#252043;--sub:#625d7b}
* {box-sizing:border-box}
body {margin:0;background:var(--bg);color:var(--ink)}
html:lang(zh) [lang=en],html:lang(en) [lang=zh-CN],[hidden] {display:none!important}
main {min-height:100vh;min-height:100svh;display:grid;grid-template-rows:56px 1fr 56px;
  padding:env(safe-area-inset-top) max(16px,env(safe-area-inset-right)) env(safe-area-inset-bottom) max(16px,env(safe-area-inset-left))}
main::after {content:""}
input,button {font:inherit;color:inherit}
button {cursor:pointer;border:0;background:none;padding:0;display:flex;align-items:center;justify-content:center;gap:8px}
button:disabled {cursor:wait;opacity:.66}
:focus-visible {outline:3px solid var(--focus);outline-offset:3px}
#lang {justify-self:end;align-self:end;color:var(--sub);padding:0 14px;font-size:.875rem;min-height:44px;border-radius:12px}
#lang svg {width:17px}
#lang:hover,#show:hover {color:var(--ink);background:var(--pane)}
section {align-self:center;justify-self:center;width:min(100%,424px);overflow:hidden;min-width:0;border-radius:20px;
  background:var(--card);border:1px solid var(--line);box-shadow:0 14px 44px -24px rgb(20 18 59 / 15%)}
header,form {padding:34px;min-width:0}
header {padding-bottom:0}
.mark {display:grid;place-items:center;width:48px;height:48px}
.mark img {width:100%;height:100%;object-fit:contain}
.mark.lock {background:var(--pane);border-radius:15px}
.mark.lock svg {width:25px;height:25px}
h1,p {overflow-wrap:anywhere;text-wrap:pretty}
h1 {margin:20px 0 8px;font-size:1.6rem;line-height:1.25;letter-spacing:-.025em;font-weight:650}
p {margin:0;color:var(--sub);font-size:.9375rem}
label {display:block;font-size:.875rem;font-weight:600}
form {padding-top:26px}
.field {position:relative;margin:8px 0 18px}
input {padding:10px 50px 10px 14px;width:100%;height:48px;background:var(--field);border:1px solid var(--line);border-radius:11px}
input:focus {outline:2px solid var(--focus);outline-offset:1px}
input[aria-invalid=true] {border-color:var(--error)}
#show {position:absolute;right:2px;top:2px;width:44px;height:44px;border-radius:9px;color:var(--sub)}
#show[aria-pressed=false] .slash {display:none}
.primary {width:100%;border-radius:11px;min-height:48px;padding:12px 16px;
  font-size:.9375rem;font-weight:600;background:var(--accent);color:var(--on-accent);line-height:1.45}
.primary svg {flex-shrink:0}
.primary:hover:not(:disabled) {box-shadow:inset 0 0 0 2px currentColor}
#status {margin-top:14px;color:var(--error);font-size:.875rem}
#status:empty {margin:0}
noscript {display:block;margin-top:12px;font-size:.875rem;color:var(--sub)}
@media(min-width:740px) {
  section.split {width:min(100%,800px);display:grid;grid-template-columns:1fr 1fr;min-height:344px}
  .split header,.split form {display:flex;flex-direction:column;justify-content:center;padding:40px}
  .split header {background:var(--pane);border-right:1px solid var(--line)}
  .split .mark.lock {background:var(--card)}
}
@media(max-width:440px) {
  header,form {padding:24px}
  header {padding-bottom:0}
  h1 {font-size:1.45rem}
  #lang {padding:0 6px}
}
@media(prefers-color-scheme:dark) {
  :root {--bg:#111215;--card:#1e2024;--pane:#27292e;--ink:#fafafa;--sub:#bbbec7;
    --field:#191a1e;--line:#474950;--focus:#b2a8ff;--error:#ff9f9a}
  :root.cat {--bg:#151324;--card:#201e32;--pane:#292541;--ink:#f6f4ff;--sub:#c6c0dd;--field:#18162a;--line:#484363}
  .primary {border:1px solid #ffffff55}
  :root.neutral .primary {background:#f3f4f6;color:#171719}
}
@media(prefers-reduced-motion:no-preference) {
  .primary,#lang,#show {transition:box-shadow .14s,background-color .14s}
  .primary:active:not(:disabled) {transform:translateY(1px)}
}
@media(forced-colors:active) {.primary {border:1px solid ButtonText}}
`;

const localeScript = `
const byId = id => document.getElementById(id);
const root = document.documentElement;
const form = byId('gate');
let en = !/^zh/i.test(navigator.language);
try {
  const saved = localStorage.getItem('hachime.gate.language');
  if (saved === 'en' || saved === 'zh') en = saved === 'en';
} catch {}
function localize() {
  root.lang = en ? 'en' : 'zh-CN';
  document.title = byId('title').children[en ? 1 : 0].textContent;
  byId('lang').textContent = en ? '简体中文' : 'English';
  byId('lang').prepend(globe.cloneNode(true));
  refresh();
}
const globe = byId('lang').firstElementChild;
byId('lang').addEventListener('click', () => {
  en = !en;
  try { localStorage.setItem('hachime.gate.language',en ? 'en' : 'zh'); } catch {}
  localize();
});
`;

const passwordScript = String.raw`
const input = byId('password');
const button = byId('submit');
const show = byId('show');
let busy = false;
let message = '';
const messages = {
  empty: ['请输入访问口令。','Enter your passcode.'],
  wrong: ['口令不正确，请重试。','Incorrect passcode. Try again.'],
  limit: ['尝试次数过多，请稍后再试。','Too many attempts. Try again later.'],
  blocked: ['无法验证访问权限，请联系管理员。','Access could not be verified. Contact the site administrator.'],
  cookie: ['会话未生效，请允许 Cookie 后重试。','Allow cookies and try again.'],
  network: ['无法连接验证服务，请检查网络后重试。','Unable to connect. Check your connection and try again.'],
  timeout: ['验证超时，请重试。','Verification timed out. Try again.'],
  failed: ['暂时无法完成验证，请稍后重试。','Unable to verify your passcode. Try again later.']
};
function refresh() {
  show.setAttribute('aria-label', en ? 'Show passcode' : '显示口令');
  input.setAttribute('aria-invalid', String(message === 'wrong' || message === 'empty'));
  byId('status').textContent = message ? messages[message][en ? 1 : 0] : '';
  form.setAttribute('aria-busy', String(busy));
  input.readOnly = busy;
  button.disabled = busy;
  byId('ready').hidden = busy;
  byId('pending').hidden = !busy;
}
function destination() {
  const value = new URLSearchParams(location.search).get('redirect');
  if (value && !/[\x00-\x20\\]/.test(value) && !value.startsWith('//')) {
    try {
      const url = new URL(value, location.href);
      if (url.origin === location.origin && !url.username && !url.password && /^https?:$/.test(url.protocol)) return url.href;
    } catch {}
  }
  return location.href;
}
show.addEventListener('click', () => {
  const reveal = input.type === 'password';
  input.type = reveal ? 'text' : 'password';
  show.setAttribute('aria-pressed', String(reveal));
  input.focus();
});
input.addEventListener('input', () => { if (message) { message = ''; refresh(); } });
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (busy) return;
  if (!input.value.trim()) { message = 'empty'; refresh(); input.focus(); return; }
  busy = true;
  message = '';
  refresh();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  const options = {
    credentials: 'same-origin', cache: 'no-store', redirect: 'error',
    referrerPolicy: 'no-referrer', signal: controller.signal,
  };
  try {
    const response = await fetch('/api/v1/auth/verify', {
      ...options, method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({password:input.value.trim()}),
    });
    if (!response.ok) {
      message = ({401:'wrong',403:'blocked',429:'limit'})[response.status] || 'failed';
      if (message === 'wrong') { input.focus(); input.select(); }
      return;
    }
    const payload = await response.json();
    if (payload?.code !== 0 || payload.data?.granted !== true) { message = 'failed'; return; }
    const session = await fetch('/api/v1/auth/session', options);
    if (!session.ok) { message = session.status === 401 ? 'cookie' : 'failed'; return; }
    const confirmation = await session.json();
    if (confirmation?.code !== 0 || confirmation.data?.authenticated !== true) { message = 'cookie'; return; }
    input.value = '';
    const next = destination();
    if (next === location.href) location.reload();
    else location.replace(next);
  } catch (error) {
    message = controller.signal.aborted ? 'timeout' : error.name === 'TypeError' ? 'network' : 'failed';
  } finally {
    clearTimeout(timer);
    if (message) { busy = false; refresh(); }
  }
});
`;

const ssoScript = `
function refresh() {}
const path = location.pathname;
byId('returnTo').value = path.startsWith('/') && !path.startsWith('//') ? path : '/';
`;

export function renderBrandedGate(
  input: GateBrand,
  nonce: string,
  auth: AuthMode = 'password',
): string {
  const brand = normalizeGateBrand(input);
  safeNonce(nonce);
  const sso = auth === 'sso';
  const heading = bilingual(brand.title || '访问验证', brand.titleEn || 'Access verification');
  const description = bilingual(
    brand.subtitle || (sso ? '请使用组织账号登录后继续。' : '此页面受口令保护，请输入访问口令。'),
    brand.subtitleEn || (sso ? 'Sign in with your organization to view this page.' : 'Enter the passcode to view this page.'),
  );
  const mark = brand.logo
    ? '<img alt="" width="48" height="48" src="' + brand.logo + '">'
    : brand.theme === 'cat' ? cat : lock;
  const controls = sso ? `
  <form id="gate" method="post" action="/__hachime/sso/login">
    <input type="hidden" id="returnTo" name="returnTo" value="/">
    <button type="submit" class="primary">${bilingual('使用组织账号登录', 'Sign in with your organization')}${arrow}</button>
  </form>` : `
  <form id="gate" method="post" novalidate>
    <label for="password">${bilingual('访问口令', 'Passcode')}</label>
    <div class="field">
      <input id="password" type="password" required autocomplete="current-password" autocapitalize="none" spellcheck="false"
        autocorrect="off" aria-describedby="status" autofocus>
      <button type="button" id="show" aria-label="显示口令" aria-pressed="false" aria-controls="password">${eye}</button>
    </div>
    <button id="submit" type="submit" class="primary" disabled>
      <span id="ready">${bilingual('继续访问', 'Continue')}</span>
      <span id="pending" hidden>${bilingual('正在验证…', 'Verifying…')}</span>${arrow}
    </button>
    <p id="status" role="alert" aria-live="polite"></p>
    <noscript>请启用 JavaScript 后重试。 Enable JavaScript to continue.</noscript>
  </form>`;
  return `<!doctype html>
<html lang="zh-CN" class="${brand.theme}${brand.accent === '#202124' ? ' neutral' : ''}">
<head>
  <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
  <meta name="robots" content="noindex,nofollow,noarchive"><meta name="referrer" content="${sso ? 'same-origin' : 'no-referrer'}">
  <title>访问验证</title>
  <style nonce="${nonce}">:root{--accent:${brand.accent};--on-accent:${onAccent(brand.accent)}}${styles}</style>
</head>
<body>
<main>
  <button type="button" id="lang">${globe}English</button>
  <section class="${brand.layout}" aria-labelledby="title">
    <header>
      <div class="mark${brand.theme === 'plain' && !brand.logo ? ' lock' : ''}">${mark}</div>
      <h1 id="title">${heading}</h1>
      <p>${description}</p>
    </header>
    ${controls}
  </section>
</main>
<script nonce="${nonce}">(() => {'use strict';
${localeScript}
${sso ? ssoScript : passwordScript}
localize();
})();</script>
</body></html>`;
}
