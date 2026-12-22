export const PAUSE_COOKIE = 'mofu_analytics_paused_v1';
const ID_COOKIE = 'mofu_analytics_browser_v1';
export function browserCollectionPaused(cookie: string) {
  return cookie.split(';').some(item => item.trim() === `${PAUSE_COOKIE}=1`);
}
export function sharedBrowserId(cookie: string, now = Date.now()) {
  const values = cookie.split(';').map(item => item.trim()).filter(item => item.startsWith(`${ID_COOKIE}=`));
  if (values.length !== 1) return null;
  const [id, created, ...extra] = values[0].slice(ID_COOKIE.length + 1).split('.');
  const at = Number(created);
  return !extra.length && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(id)
    && Number.isSafeInteger(at) && at > 0 && at <= now && now < at + 90 * 86400000 ? id.toLowerCase() : null;
}
export function sharedCookieScope(host: string, domain: string | null) {
  return domain && /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(domain) && (host === domain || host.endsWith(`.${domain}`)) ? domain : null;
}
export async function browserVisitorId(cookie: string, domain: string, digest = crypto.subtle) {
  const id = sharedBrowserId(cookie);
  if (!id) return null;
  const bytes = await digest.digest('SHA-256', new TextEncoder().encode(JSON.stringify(['shared', domain, id])));
  return 'shared:' + [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}
