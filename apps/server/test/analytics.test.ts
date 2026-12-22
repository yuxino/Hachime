import express from 'express';
import request from 'supertest';
import { runInNewContext } from 'node:vm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/config/database', () => ({ ensureDataSourceInitialized: vi.fn() }));
vi.mock('../src/config/env', () => ({ getEnvironment: () => ({ analyticsEnabled: true }) }));

import { AnalyticsService, emptyAnalytics } from '../src/analytics/service';
import { createAnalyticsRouter } from '../src/analytics/routes';
import { normalizeAnalyticsPath, normalizeAnalyticsReferrer } from '../src/analytics/privacy';
import { buildAnalyticsTracker, injectAnalyticsTracker } from '../src/analytics/tracker';
import { ANALYTICS_SCHEMA_SQL, assertAnalyticsSchema, migrateAnalytics } from '../src/migrations/analytics';
import { createControlPlaneAuth } from '../src/middleware/control-plane-auth';

const NOW = new Date('2026-09-07T12:00:00Z');

describe('privacy normalization', () => {
  it('drops query/hash, email, UUID, numeric ID and credentials from paths', () => {
    expect(normalizeAnalyticsPath('/docs/setup?token=secret#email')).toBe('/docs/setup');
    expect(normalizeAnalyticsPath('/users/alice@example.com')).toBe('/users/:id');
    expect(normalizeAnalyticsPath('/profiles/Alice')).toBe('/profiles/:id');
    expect(normalizeAnalyticsPath('/posts/42/550e8400-e29b-41d4-a716-446655440000')).toBe('/posts/:id/:id');
    expect(normalizeAnalyticsPath('/reset/abcsecret')).toBe('/reset/:id');
    expect(normalizeAnalyticsPath('/x/%2Fsecret')).toBe('/x/:id');
    expect(normalizeAnalyticsPath('//evil.example/path')).toBeNull();
    expect(normalizeAnalyticsPath('https://evil.example/path')).toBeNull();
  });
  it.each([
    'http://192.168.1.20/private?token=secret', 'https://203.0.113.44/account',
    'http://[2001:db8::1234]/', 'http://[::ffff:127.0.0.1]/',
    'http://127.1/', 'http://2130706433/', 'http://0x7f000001/',
    'http://localhost/', 'http://admin.localhost:3000/', 'http://ADMIN.LOCALHOST./',
  ])('redacts literal IP and localhost referrers: %s', (referrer) => {
    expect(normalizeAnalyticsReferrer(referrer, 'site.example')).toBe('other');
  });
  it('does not overmatch ordinary domain names or retain a same-host literal IP', () => {
    expect(normalizeAnalyticsReferrer('https://localhost.example/docs', 'site.example')).toBe('localhost.example');
    expect(normalizeAnalyticsReferrer('https://notlocalhost.example/', 'site.example')).toBe('notlocalhost.example');
    expect(normalizeAnalyticsReferrer('http://192.168.1.20/', '192.168.1.20')).toBe('other');
    expect(normalizeAnalyticsReferrer('https://site.example./docs', 'site.example')).toBe('internal');
  });
  it('stores only referrer hostname', () => {
    expect(normalizeAnalyticsReferrer('https://user:secret@search.example:443/private?q=secret#name', 'site.example')).toBe('search.example');
    expect(normalizeAnalyticsReferrer('https://site.example/private', 'site.example')).toBe('internal');
    expect(normalizeAnalyticsReferrer('javascript:secret', 'site.example')).toBe('direct');
    expect(normalizeAnalyticsReferrer('', 'site.example')).toBe('direct');
  });
});

describe('tracker browser behavior', () => {
  function browser(privacy = false, cookie = '') {
    const fetch = vi.fn().mockResolvedValue({});
    const location = { pathname: '/docs', search: '?token=secret', hash: '#secret' };
    const listeners: Record<string, () => void> = {};
    const history = { pushState: () => {}, replaceState: () => {} };
    const window = { addEventListener: (name: string, callback: () => void) => { listeners[name] = callback; } };
    const navigator = { doNotTrack: privacy ? '1' : '0', globalPrivacyControl: false };
    const context = { window, navigator, location, history, fetch, URL, document: { referrer: 'https://search.example/query?email=secret', cookie } };
    runInNewContext(buildAnalyticsTracker(), context);
    return { ...context, listeners, context };
  }
  it('tracks initial and history navigation once and avoids query/hash-only views', () => {
    const state = browser();
    expect(state.fetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(state.fetch.mock.calls[0][1].body)).toEqual({ path: '/docs', referrer: 'https://search.example' });
    state.history.replaceState();
    expect(state.fetch).toHaveBeenCalledTimes(1);
    state.location.pathname = '/users/alice@example.com';
    state.history.pushState();
    expect(JSON.parse(state.fetch.mock.calls[1][1].body).path).toBe('/users/:id');
    state.location.pathname = '/docs';
    state.listeners.popstate();
    expect(state.fetch).toHaveBeenCalledTimes(3);
    runInNewContext(buildAnalyticsTracker(), state.context);
    expect(state.fetch).toHaveBeenCalledTimes(3);
  });
  it('honors DNT and GPC including changes during navigation', () => {
    const state = browser(true);
    expect(state.fetch).not.toHaveBeenCalled();
    state.navigator.doNotTrack = '0';
    state.navigator.globalPrivacyControl = true;
    state.history.pushState();
    expect(state.fetch).not.toHaveBeenCalled();
  });
  it('pauses before the initial view, resumes navigation, and rechecks duplicate pause cookies', () => {
    const state = browser(false, 'mofu_analytics_paused_v1=0; mofu_analytics_paused_v1=1');
    expect(state.fetch).not.toHaveBeenCalled();
    state.document.cookie = '';
    state.history.pushState();
    expect(state.fetch).toHaveBeenCalledTimes(1);
    state.document.cookie = 'mofu_analytics_paused_v1=1; mofu_analytics_paused_v1=0';
    state.location.pathname = '/paused';
    state.history.pushState();
    expect(state.fetch).toHaveBeenCalledTimes(1);
    state.document.cookie = '';
    state.history.pushState();
    expect(state.fetch).toHaveBeenCalledTimes(2);
    state.navigator.globalPrivacyControl = true;
    state.location.pathname = '/privacy';
    state.history.pushState();
    expect(state.fetch).toHaveBeenCalledTimes(2);
  });
  it('injects once without modifying unrelated scripts', () => {
    const html = injectAnalyticsTracker('<html><head></head><body><script src="/app.js"></script></body></html>');
    expect(html).toContain('src="/app.js"');
    expect(injectAnalyticsTracker(html).match(/id="mofu-analytics"/g)).toHaveLength(1);
  });
});

describe('analytics HTTP write/read and authentication', () => {
  const service = { record: vi.fn(), summary: vi.fn(), dashboard: vi.fn(), projectTrends: vi.fn() };
  const resolveProject = vi.fn();
  const canAccessProject = vi.fn();
  function app(enabled = true, maxRequestsPerMinute = 60) {
    const app = express();
    app.use(createControlPlaneAuth({ adminToken: 'admin-secret', releaseToken: 'release-secret', adminAuthEnabled: true }));
    app.use(express.json());
    const routes = createAnalyticsRouter({ service, resolveProject, canAccessProject, enabled: () => enabled, maxRequestsPerMinute });
    app.use('/api/v1/analytics', routes);
    app.use('/analytics', routes);
    return app;
  }
  function collect(app: express.Express) {
    return request(app).post('/api/v1/analytics/collect').set('Host', 'site.example').set('Origin', 'http://site.example');
  }
  beforeEach(() => {
    vi.clearAllMocks();
    service.record.mockResolvedValue(undefined);
    service.summary.mockResolvedValue(emptyAnalytics('site', 7, true, NOW));
    resolveProject.mockResolvedValue('site');
    canAccessProject.mockResolvedValue(true);
  });
  it('accepts sanitized same-origin views and derives project from host', async () => {
    await collect(app()).send({ path: '/docs?secret=foo', referrer: 'https://search.example/private?secret=foo' }).expect(204);
    expect(service.record).toHaveBeenCalledWith('site', '/docs', 'search.example', expect.any(Date), expect.objectContaining({ country: 'ZZ' }), undefined);
    await collect(app()).send({ project: 'other', path: '/' }).expect(400);
  });
  it('uses allowlisted markers only when the actual referrer is absent', async () => {
    const linkSource = { param: 'ref', value: 'producthunt' };
    await collect(app()).send({ path: '/', referrer: '', linkSource }).expect(204);
    expect(service.record.mock.calls.at(-1)?.[2]).toBe('ref:producthunt.com');
    await collect(app()).send({ path: '/', referrer: 'https://github.com/project', linkSource }).expect(204);
    expect(service.record.mock.calls.at(-1)?.[2]).toBe('github.com');
    await collect(app()).send({ path: '/', linkSource: { param: 'ref', value: 'private' } }).expect(400);
  });
  it('passes only the redacted referrer category to aggregate storage', async () => {
    await collect(app()).send({ path: '/docs', referrer: 'http://[2001:db8::1234]/private' }).expect(204);
    expect(service.record).toHaveBeenCalledWith('site', '/docs', 'other', expect.any(Date), expect.any(Object), undefined);
    expect(JSON.stringify(service.record.mock.calls)).not.toContain('2001:db8');
  });
  it('keeps reviewed app provenance in collection without storing its private URL or replacing it with a marker', async () => {
    await collect(app()).send({ path: '/', referrer: 'android-app://com.google.android.googlequicksearchbox/https/www.google.com/private?q=private', linkSource: { param: 'utm_source', value: 'reddit' } }).expect(204);
    expect(service.record.mock.calls.at(-1)?.[2]).toBe('android-app:com.google.android.googlequicksearchbox');
    expect(JSON.stringify(service.record.mock.calls)).not.toContain('private');
    await collect(app()).send({ path: '/', referrer: 'android-app://unknown.private.app/secret' }).expect(204);
    expect(service.record.mock.calls.at(-1)?.[2]).toBe('direct');
    await collect(app()).send({ path: '/', referrer: '', linkSource: { param: 'utm_source', value: 'reddit' } }).expect(204);
    expect(service.record.mock.calls.at(-1)?.[2]).toBe('utm_source:reddit.com');
    await collect(app()).send({ path: '/', referrer: '', linkSource: { param: 'ref', value: 'reddit' } }).expect(400);
  });
  it('accepts only an optional UUIDv4 visitor identifier while retaining legacy PV', async () => {
    const visitorId = 'B5212AF3-BD94-40B1-AE3F-B6141DC0A8E2';
    await collect(app()).send({ path: '/docs', visitorId }).expect(204);
    expect(service.record).toHaveBeenCalledWith('site', '/docs', 'direct', expect.any(Date), expect.any(Object), visitorId.toLowerCase());
    for (const invalid of [null, 42, {}, [], '', 'user@example.com', '192.0.2.1', '550e8400-e29b-11d4-a716-446655440000', `${visitorId}extra`, `${visitorId}\n`]) {
      await collect(app()).send({ path: '/docs', visitorId: invalid }).expect(400);
    }
    expect(service.record).toHaveBeenCalledTimes(1);
    expect(resolveProject).toHaveBeenCalledTimes(1);
    await collect(app()).send({ path: '/docs' }).expect(204);
    expect(service.record).toHaveBeenLastCalledWith('site', '/docs', 'direct', expect.any(Date), expect.any(Object), undefined);
  });
  it('rejects foreign and missing origins before any database work', async () => {
    await collect(app()).set('Origin', 'https://foreign.example').send({ path: '/' }).expect(403);
    await request(app()).post('/api/v1/analytics/collect').send({ path: '/' }).expect(403);
    expect(resolveProject).not.toHaveBeenCalled();
    expect(service.record).not.toHaveBeenCalled();
  });
  it('honors server DNT/GPC and disabled mode without persisting', async () => {
    await collect(app()).set('DNT', '1').send({ path: '/' }).expect(204);
    await collect(app()).set('Sec-GPC', '1').send({ path: '/' }).expect(204);
    await collect(app(false)).send({ path: '/' }).expect(204);
    expect(service.record).not.toHaveBeenCalled();
  });
  it('rejects nonexistent sites and protected sites without authentication', async () => {
    resolveProject.mockResolvedValueOnce(null);
    await collect(app()).send({ path: '/' }).expect(404);
    canAccessProject.mockResolvedValueOnce(false);
    await collect(app()).send({ path: '/' }).expect(401);
    expect(service.record).not.toHaveBeenCalled();
  });
  it('rate limits before project lookup and bounds backend errors', async () => {
    const instance = app(true, 1);
    await collect(instance).send({ path: '/' }).expect(204);
    await collect(instance).send({ path: '/' }).expect(429);
    expect(resolveProject).toHaveBeenCalledTimes(1);
    service.record.mockRejectedValueOnce(new Error('DB_PASSWORD=secret'));
    const response = await collect(app()).send({ path: '/' }).expect(503);
    expect(response.text).not.toContain('secret');
  });
  it('requires admin on all read routes and refuses root aliases', async () => {
    const instance = app();
    await request(instance).get('/api/v1/analytics/projects/site').expect(401);
    await request(instance).get('/api/v1/analytics/projects/site').set('Authorization', 'Bearer wrong').expect(401);
    await request(instance).get('/api/v1/analytics/projects/site').set('Authorization', 'Bearer release-secret').expect(403);
    await request(instance).get('/analytics/projects/site').set('Authorization', 'Bearer admin-secret').expect(404);
    expect(service.summary).not.toHaveBeenCalled();
    const response = await request(instance).get('/api/v1/analytics/projects/site?days=7').set('Authorization', 'Bearer admin-secret').expect(200);
    expect(response.headers['cache-control']).toContain('no-store');
    expect(response.body.data).toMatchObject({ project: 'site', days: 7, enabled: true });
    await request(instance).get('/api/v1/analytics/projects/site?days=365').set('Authorization', 'Bearer admin-secret').expect(400);
  });
  it('returns disabled status without touching the database', async () => {
    const response = await request(app(false)).get('/api/v1/analytics/projects/site?days=30').set('Authorization', 'Bearer admin-secret').expect(200);
    expect(response.body.data.enabled).toBe(false);
    expect(response.body.data.daily).toHaveLength(30);
    expect(service.summary).not.toHaveBeenCalled();
  });
});

describe('aggregate SQL persistence', () => {
  it('serializes dimension budgets after the total-row lock and folds only new excess values', async () => {
    const query = vi.fn(async (sql: string, params?: unknown[]) => {
      if (sql.startsWith('SELECT COUNT')) return [{ count: params?.[3] === 'path' ? 500 : 100, existing: 0 }];
      return [];
    });
    const transaction = vi.fn(async (callback) => callback({ query }));
    const service = new AnalyticsService(async () => ({ query, transaction }));
    await service.record('site', '/new-path', 'new.example', NOW);
    expect(query.mock.calls[0][0]).toContain('ON DUPLICATE KEY UPDATE');
    expect(query.mock.calls[0][1]?.[2]).toBe('total');
    expect(query.mock.calls.filter(([sql]) => sql.startsWith('INSERT INTO `page_view_aggregates`')).map(([, params]) => params?.[4])).toEqual(['', '/:other', 'other']);
    query.mockImplementation(async (sql: string) => sql.startsWith('SELECT COUNT') ? [{ count: 501, existing: 1 }] : []);
    await service.record('site', '/existing', 'existing.example', NOW);
    expect(query.mock.calls.filter(([sql]) => sql.startsWith('INSERT INTO `page_view_aggregates`')).slice(-3).map(([, params]) => params?.[4])).toEqual(['', '/existing', 'existing.example']);
  });
  it('atomically increments three dimensions, uses parameter binding and retains only 90 days', async () => {
    const query = vi.fn().mockResolvedValue([]);
    const transaction = vi.fn(async (callback) => callback({ query }));
    const service = new AnalyticsService(async () => ({ query, transaction }));
    await service.record('site', '/docs', 'search.example', NOW);
    expect(transaction).toHaveBeenCalledTimes(1);
    const inserts = query.mock.calls.filter(([sql]) => sql.startsWith('INSERT INTO `page_view_aggregates`'));
    expect(inserts).toHaveLength(3);
    expect(inserts.every(([sql]) => sql.includes('ON DUPLICATE KEY UPDATE'))).toBe(true);
    expect(inserts.map(([, params]) => params[2])).toEqual(['total', 'path', 'referrer']);
    expect(inserts.map(([, params]) => params[4])).toEqual(['', '/docs', 'search.example']);
    expect(query).toHaveBeenCalledWith('DELETE FROM `page_view_aggregates` WHERE `day` < ?', ['2026-06-10']);
  });
  it('fills missing UTC dates and converts MySQL bigint counts', async () => {
    const query = vi.fn().mockResolvedValueOnce([
      { dimension: 'daily', value: '2026-09-07', pageViews: '3' },
      { dimension: 'path', value: '/docs', pageViews: '3' },
      { dimension: 'referrer', value: 'direct', pageViews: '3' },
    ]);
    const service = new AnalyticsService(async () => ({ query, transaction: vi.fn() }));
    const result = await service.summary('site', 7, NOW);
    expect(result.totalPageViews).toBe(3);
    expect(result.daily).toHaveLength(7);
    expect(result.daily[0]).toEqual({ date: '2026-09-01', pageViews: 0 });
    expect(result.daily[6]).toEqual({ date: '2026-09-07', pageViews: 3 });
    expect(result.pages).toEqual([{ path: '/docs', pageViews: 3 }]);
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0][0]).toContain('UNION ALL');
    expect(query.mock.calls[0][1]).toEqual(Array(3).fill(['site', '2026-09-01', '2026-09-07']).flat());
  });
});

describe('analytics migration', () => {
  const indexes = [...['project', 'day', 'dimension', 'valueHash'].map((Column_name, index) => ({ Column_name, Key_name: 'PRIMARY', Seq_in_index: index + 1, Non_unique: 0 })),
    { Column_name: 'day', Key_name: 'IDX_analytics_retention', Seq_in_index: 1, Non_unique: 1 }];
  const columns = Object.entries({ day: 'date', project: 'varchar(128)', dimension: 'varchar(16)', valueHash: 'char(64)', value: 'varchar(255)', pageViews: 'bigint unsigned' }).map(([Field, Type]) => ({ Field, Type, Null: 'NO', Collation: Field === 'value' ? 'utf8mb4_bin' : ['project', 'dimension', 'valueHash'].includes(Field) ? 'ascii_bin' : null }));
  it('creates the aggregate table idempotently and validates its unique key', async () => {
    const query = vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([columns, []]).mockResolvedValueOnce([indexes, []]).mockResolvedValueOnce([[{ ENGINE: 'InnoDB' }], []]);
    await migrateAnalytics({ query });
    expect(query.mock.calls[0][0]).toBe(ANALYTICS_SCHEMA_SQL);
    expect(ANALYTICS_SCHEMA_SQL).toContain('CREATE TABLE IF NOT EXISTS');
    expect(ANALYTICS_SCHEMA_SQL).not.toMatch(/userAgent|sessionId|ipAddress/);
  });
  it('fails closed for missing table/columns and missing primary key', async () => {
    await expect(assertAnalyticsSchema({ query: vi.fn().mockRejectedValue(new Error('missing table')) })).rejects.toThrow('missing table');
    await expect(assertAnalyticsSchema({ query: vi.fn().mockResolvedValueOnce(columns).mockResolvedValueOnce([]) })).rejects.toThrow('primary key');
    await expect(assertAnalyticsSchema({ query: vi.fn().mockResolvedValueOnce(columns).mockResolvedValueOnce(indexes).mockResolvedValueOnce([{ ENGINE: 'InnoDB' }]) })).resolves.toBeUndefined();
    await expect(assertAnalyticsSchema({ query: vi.fn().mockResolvedValueOnce(columns.map((column) => column.Field === 'pageViews' ? { ...column, Type: 'int' } : column)) })).rejects.toThrow('pageViews');
    await expect(assertAnalyticsSchema({ query: vi.fn().mockResolvedValueOnce(columns).mockResolvedValueOnce(indexes.slice(0, 4)) })).rejects.toThrow('day index');
    await expect(assertAnalyticsSchema({ query: vi.fn().mockResolvedValueOnce(columns).mockResolvedValueOnce(indexes).mockResolvedValueOnce([{ ENGINE: 'MyISAM' }]) })).rejects.toThrow('InnoDB');
    await expect(assertAnalyticsSchema({ query: vi.fn().mockResolvedValueOnce(columns.map((column) => column.Field === 'value' ? { ...column, Collation: 'utf8mb4_general_ci' } : column)) })).rejects.toThrow('utf8mb4_bin');
  });
});
