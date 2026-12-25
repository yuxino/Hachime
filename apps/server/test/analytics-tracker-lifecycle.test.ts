import { randomUUID } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { buildAnalyticsTracker } from '../src/analytics/tracker';
import { normalizeAnalyticsError, normalizeAnalyticsUtm, normalizeServerReferrerUrl } from '../src/analytics/telemetry';

const prefix = 'mofu';
const start = Date.parse('2026-12-24T12:00:00Z');
function load({
  stored = new Map<string, string>(), at = start, blocked = false, privacy = '', search = '', referrer = '',
  type = 'navigate', pathname = '/docs', collectEngagement = true,
} = {}) {
  const fetch = vi.fn().mockResolvedValue({ status: 204 });
  const listeners = new Map<string, (event: object) => void>();
  const storage = {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, raw: string) => stored.set(key, raw),
    removeItem: (key: string) => stored.delete(key),
  };
  const origin = 'https://site.example';
  const location = { origin, pathname, search, protocol: 'https:', hostname: 'site.example' };
  const navigator = { doNotTrack: privacy === 'dnt' ? '1' : '0', globalPrivacyControl: privacy === 'gpc' };
  const document = {
    referrer, visibilityState: 'visible', cookie: privacy === 'cookie' ? prefix + '_analytics_paused_v1=1' : '',
    documentElement: { clientHeight: 500, scrollHeight: 1000 },
  };
  const history = { pushState() {}, replaceState() {}, length: 2 };
  const window = {
    crypto: { randomUUID }, innerWidth: 1280, matchMedia: () => ({ matches: true }),
    get sessionStorage() { if (blocked) throw Error('disabled'); return storage; },
    get localStorage() { if (blocked) throw Error('disabled'); return storage; },
    addEventListener: (name: string, fn: (event: object) => void) => listeners.set(name, fn),
    performance: { getEntriesByType: () => [{ type, responseStart: 90 }] },
  };
  runInNewContext(buildAnalyticsTracker([], null, {releaseVersion: 42, config: { collectEngagement }}), {
    location, navigator, document, history, window, fetch, URL, URLSearchParams, Date: { now: () => at },
  });
  const api = (window as unknown as Record<string, {track: (name: string, url?: string) => void}>)[prefix + 'Analytics'];
  return {
    fetch, api, stored, navigator,
    go(next: string) { location.pathname = next; history.pushState(); },
    advance(ms: number) { at += ms; },
    emit(name: string, event = {}) { listeners.get(name)?.(event); },
    rows: () => fetch.mock.calls.map(([, options]) => JSON.parse(options.body)),
  };
}

describe('generated tracker in a document lifecycle', () => {
  it('retains only the package extension when a download filename must be masked', () => {
    const p = load();
    p.api.track('download', 'https://cdn.example/builds/0123456789abcdef0123456789abcdef.AppImage?key=private');
    expect(p.rows()[1].target).toBe('https://cdn.example/builds/:id.appimage');
  });

  it('keeps the behavior sequence contiguous across telemetry and errors', () => {
    const p = load({ referrer: 'https://search.example/private?q=hidden', search: '?utm_source=github' });
    p.advance(2000);
    p.go('/pricing');
    p.emit('error', { message: 'unexpected' });
    p.api.track('download');
    p.emit('pagehide');
    const rows = p.rows();
    expect(rows.map(row => row.type)).toEqual(['pageview','telemetry','pageview','error','event','telemetry']);
    expect(rows.filter(row => row.type === 'event' || row.type === 'pageview').map(row => row.sequence)).toEqual([1,2,3]);
    for (const signal of rows.filter(row => row.type === 'telemetry' || row.type === 'error')) {
      expect(signal).toMatchObject({ releaseVersion: 42, viewportBucket: 'md', colorScheme: 'dark' });
      for (const key of ['visitorId','sessionId','sequence','eventId','linkSource','utm','referrerUrl','referrer']) {
        expect(signal).not.toHaveProperty(key);
      }
    }
  });
  it('reports a short exit only for the first page without another tracked action', () => {
    const first = load();
    first.advance(800);
    first.emit('pagehide');
    expect(first.rows().at(-1).engagement.bounced).toBe(true);

    const next = load({ stored: first.stored, type: 'reload', at: start + 1000 });
    next.advance(800);
    next.emit('pagehide');
    expect(next.rows().at(-1).engagement.bounced).toBe(false);

    const spa = load();
    spa.advance(800);
    spa.go('/about');
    expect(spa.rows()[1].engagement.bounced).toBe(false);
  });
  it('records vitals without engagement and does not consume the next sequence', () => {
    const p = load({collectEngagement:false});
    p.emit('pagehide');
    expect(p.rows().at(-1)).toMatchObject({type:'telemetry',vitals:{ttfb:90}});
    expect(p.rows().at(-1)).not.toHaveProperty('engagement');
    expect(load({stored:p.stored, type:'reload'}).rows()[0].sequence).toBe(2);
  });
  it('resumes the latest tab sequence after a persisted history return, once', () => {
    const p = load({ referrer:'https://search.example/', search:'?utm_source=hn' });
    p.emit('pageshow',{persisted:false});
    p.emit('pagehide',{persisted:true});
    const next = load({stored:p.stored, referrer:'https://site.example/docs', pathname:'/about'});
    next.emit('pagehide');
    p.emit('pageshow',{persisted:true});
    p.api.track('download');
    const visible = [...p.rows().slice(0,1), ...next.rows(), ...p.rows().slice(1)].filter(row => row.sequence);
    expect(visible.map(row => row.sequence)).toEqual([1,2,3,4]);
    expect(new Set(visible.map(row=>row.sessionId)).size).toBe(1);
    expect(visible[2]).toMatchObject({type:'pageview', path:'/docs', referrer:'https://search.example',utm:{source:'news.ycombinator.com'}});
  });
  it('expires attribution by page activity even when a click was reported', () => {
    const p = load({ referrer:'https://search.example/', search:'?utm_source=github' });
    p.advance(29*60000);
    p.api.track('share');
    expect(p.rows().at(-1).utm.source).toBe('github.com');
    p.advance(60000);
    p.go('/later');
    expect(p.rows().at(-1).referrer).toBe('https://site.example');
    expect(p.rows().at(-1)).not.toHaveProperty('utm');
    expect(p.rows().at(-1)).not.toHaveProperty('linkSource');
  });
  it('retains non-identifying acquisition on anonymous PV when storage access itself throws', () => {
    const p = load({blocked:true, search:'?utm_source=hn&utm_campaign=issue-1&token=hidden'});
    p.go('/next');
    p.api.track('download');
    expect(p.rows()).toHaveLength(2);
    for (const row of p.rows()) {
      expect(row).toMatchObject({utm:{source:'news.ycombinator.com',campaign:'issue-1'},releaseVersion:42,linkSource:{param:'utm_source',value:'news.ycombinator.com'}});
      for (const key of ['visitorId','sessionId','browserId','eventId','pageUrl']) expect(row).not.toHaveProperty(key);
    }
    expect(p.stored.size).toBe(0);
  });
  it('retains a sanitized external entry through reloads and clears it on direct entry', () => {
    const external = load({
      search: '?utm_source=newsletter&utm_campaign=Issue+5&utm_term=private@example.org',
      referrer: 'https://community.example/articles/intro?code=privateToken',
    });
    const reload = load({ stored: external.stored, type: 'reload', search: '?utm_source=reddit' });
    const internal = load({ stored: reload.stored, referrer: 'https://site.example/docs', pathname: '/about' });
    for (const p of [external, reload, internal]) {
      expect(p.rows()[0]).toMatchObject({
        referrer: 'https://community.example',
        referrerUrl: 'https://community.example/articles/intro',
        utm: { source: 'newsletter', campaign: 'issue-5' },
      });
      expect(JSON.stringify([p.rows(), Array.from(p.stored.values())])).not.toContain('private');
    }
    const direct = load({ stored: internal.stored });
    expect(direct.rows()[0].referrer).toBe('');
    expect(direct.rows()[0]).not.toHaveProperty('utm');
    expect(direct.rows()[0]).not.toHaveProperty('referrerUrl');
  });
  it.each([
    ['?ref=producthunt', 'producthunt.com'], ['?via=github', 'github.com'], ['?from=lark', 'feishu.cn'],
  ])('accepts reviewed referral labels in %s', (search, source) => {
    const p = load({ search });
    expect(p.rows()[0].utm).toEqual({ source });
    if (!search.startsWith('?ref=')) expect(p.rows()[0]).not.toHaveProperty('linkSource');
  });
  it('does not reuse pre-pause identity or source after the page resumes', () => {
    const p = load({ search: '?utm_source=github', referrer: 'https://search.example/guide' });
    p.navigator.globalPrivacyControl = true;
    p.emit('error', { message: 'hidden' });
    p.go('/paused');
    p.emit('pagehide');
    expect(p.rows()).toHaveLength(1);
    p.navigator.globalPrivacyControl = false;
    p.go('/resumed');
    const [first, resumed] = p.rows();
    expect(resumed).toMatchObject({ path: '/resumed', sequence: 1, referrer: 'https://site.example' });
    expect(resumed.sessionId).not.toBe(first.sessionId);
    expect(resumed).not.toHaveProperty('utm');
    expect(resumed).not.toHaveProperty('referrerUrl');
  });
  it('drops stale acquisition metadata if the original source is absent, and cleans stored tokens again', () => {
    const p = load({search:'?utm_source=github'});
    const acq = prefix+':analytics:acq:v1';
    p.stored.set(acq,JSON.stringify({touched:start,utm:{source:'github',campaign:'private@example.com'},referrerUrl:'https://unrelated.example/'}));
    const reload = load({stored:p.stored,type:'reload'});
    expect(reload.rows()[0].utm).toEqual({source:'github.com'});
    expect(reload.rows()[0]).not.toHaveProperty('referrerUrl');
    expect(reload.stored.get(acq)).not.toContain('private');
    p.stored.delete(prefix+':analytics:source:v1');
    const next = load({stored:p.stored,referrer:'https://site.example/docs'});
    expect(next.rows()[0]).not.toHaveProperty('utm');
  });
  it('does not retain private referral codes, URL queries or error details in collection requests', () => {
    const p = load({pathname:'/reset-password/privateValue', search:'?ref=privateRef&from=privateId&via=privateVia', referrer:'https://forum.example/magic-link/privateToken?secret=privateQuery'});
    p.api.track('download','https://cdn.example/token/privateCode/file.zip');
    p.emit('error',{message:'Authorization: Bearer privateSecret failed', filename:'https://cdn.example/script.js?key=privateFile'});
    for(const [,options] of p.fetch.mock.calls) expect(options.referrerPolicy).toBe('origin');
    expect(JSON.stringify([p.rows(),Array.from(p.stored.values())])).not.toMatch(/private/i);
    expect(p.rows()[1].target).toBe('https://cdn.example/token/:id/file.zip');
    expect(p.rows()[0].referrerUrl).toBe('https://forum.example/magic-link/:id');
  });
  it.each(['dnt','gpc','cookie'])('does not send, store or resume attribution while paused by %s',privacy=>{
    const p=load({privacy,search:'?utm_source=github',referrer:'https://search.example'});
    p.api.track('checkout');
    p.go('/private');
    p.emit('error',{message:'hidden'});
    p.emit('pagehide');
    p.emit('pageshow',{persisted:true});
    expect(p.fetch).not.toHaveBeenCalled();
    expect(p.stored.size).toBe(0);
  });
  it('redacts sensitive server-side inputs too and preserves ordinary campaign labels',()=>{
    expect(normalizeAnalyticsError({name:'Error',message:'Authorization: Bearer privateSecret'} )?.message).not.toContain('privateSecret');
    expect(normalizeServerReferrerUrl('https://forum.example/password/privateToken','site.example')).toBe('https://forum.example/password/:id');
    expect(normalizeAnalyticsUtm({campaign:'issue-1',source:'135a2018-3899-45db-8901-bdecc96e99e3'})).toEqual({campaign:'issue-1'});
  });
});
