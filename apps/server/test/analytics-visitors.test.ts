import { createHash } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/config/database', () => ({ ensureDataSourceInitialized: vi.fn() }));
import { AnalyticsService } from '../src/analytics/service';
import { buildAnalyticsTracker } from '../src/analytics/tracker';
import { normalizeAnalyticsVisitorId } from '../src/analytics/privacy';
import { ANALYTICS_IDENTIFIED_PAGE_VIEWS_ALTER, ANALYTICS_VISITOR_SCHEMA_SQL, assertAnalyticsVisitorsSchema, migrateAnalyticsVisitors } from '../src/migrations/analytics-visitors';

const ID_A = 'b5212af3-bd94-40b1-ae3f-b6141dc0a8e2';
const ID_B = '94bedb7a-f05a-46d2-8455-8cdd8ccaa555';
const NOW = new Date('2026-09-07T12:00:00Z');
const KEY = 'mofu:analytics:visitor:v1';
const LIFETIME = 90 * 86400000;

function storage(initial: string | null = null) {
  const values = new Map<string, string>(initial === null ? [] : [[KEY, initial]]);
  return { getItem: vi.fn((key: string) => values.get(key) ?? null), setItem: vi.fn((key: string, value: string) => { values.set(key, value); }), values };
}
function browser(options: { store?: ReturnType<typeof storage>; crypto?: object | null; now?: number; privacy?: 'dnt' | 'gpc'; collectResults?: (number | Error)[] } = {}) {
  const store = options.store ?? storage();
  const crypto = options.crypto === undefined ? { randomUUID: vi.fn(() => ID_A) } : options.crypto;
  const navigator = { doNotTrack: options.privacy === 'dnt' ? '1' : '0', globalPrivacyControl: options.privacy === 'gpc' };
  const location = { pathname: '/docs' };
  const history = { pushState: () => {}, replaceState: () => {} };
  let requestIndex = 0;
  const fetch = vi.fn().mockImplementation(() => {
    const result = options.collectResults?.[requestIndex++] ?? 204;
    return result instanceof Error ? Promise.reject(result) : Promise.resolve({ status: result });
  });
  const listeners: Record<string, () => void> = {};
  const window = { localStorage: store, crypto, addEventListener: (name: string, callback: () => void) => { listeners[name] = callback; } };
  const now = { value: options.now ?? NOW.getTime() };
  class BrowserDate extends Date { static now() { return now.value; } }
  runInNewContext(buildAnalyticsTracker(), { window, navigator, location, history, fetch, URL, Date: BrowserDate, document: { referrer: 'https://github.com/example?private=true' } });
  const payload = (index = fetch.mock.calls.length - 1) => JSON.parse(fetch.mock.calls[index][1].body);
  const navigate = (path: string) => { location.pathname = path; history.pushState(); };
  return { store, crypto, navigator, now, fetch, payload, navigate, listeners };
}

describe('anonymous browser identity', () => {
  it('retries a legacy collector 400 once using only the original PV fields', async () => {
    const state = browser({ collectResults: [400, 204] });
    await vi.waitFor(() => expect(state.fetch).toHaveBeenCalledTimes(2));
    expect(state.payload(0)).toEqual({ path: '/docs', referrer: 'https://github.com', visitorId: ID_A });
    expect(state.payload(1)).toEqual({ path: '/docs', referrer: 'https://github.com' });
    await new Promise(setImmediate);
    expect(state.fetch).toHaveBeenCalledTimes(2);
  });
  it('never retries the PV-only fallback a second time, even if it also returns 400', async () => {
    const state = browser({ collectResults: [400, 400] });
    await vi.waitFor(() => expect(state.fetch).toHaveBeenCalledTimes(2));
    await new Promise(setImmediate);
    expect(state.fetch).toHaveBeenCalledTimes(2);
  });
  it.each([204, 403, 429, 500, 503, new Error('network unavailable')])('does not retry an ambiguous or non-legacy response: %s', async (result) => {
    const state = browser({ collectResults: [result] });
    await new Promise(setImmediate);
    expect(state.fetch).toHaveBeenCalledTimes(1);
  });
  it('does not retry a 400 for a request that had no visitor identifier', async () => {
    const state = browser({ crypto: null, collectResults: [400] });
    await new Promise(setImmediate);
    expect(state.payload()).not.toHaveProperty('visitorId');
    expect(state.fetch).toHaveBeenCalledTimes(1);
  });
  it('reuses one identity across SPA navigation and reloads without extending its expiry', () => {
    const first = browser();
    expect(first.payload()).toEqual({ path: '/docs', referrer: 'https://github.com', visitorId: ID_A });
    first.navigate('/about');
    first.navigate('/docs');
    expect(first.fetch.mock.calls.map((_, index) => first.payload(index).visitorId)).toEqual([ID_A, ID_A, ID_A]);
    // Existing document-entry attribution is intentional; SPA pageviews retain the original host.
    expect(first.payload().referrer).toBe('https://github.com');
    const secondCrypto = { randomUUID: vi.fn(() => ID_B) };
    const second = browser({ store: first.store, crypto: secondCrypto, now: NOW.getTime() + 86400000 });
    expect(second.payload().visitorId).toBe(ID_A);
    expect(secondCrypto.randomUUID).not.toHaveBeenCalled();
    expect(first.store.setItem).toHaveBeenCalledTimes(1);
    expect(JSON.parse(first.store.values.get(KEY)!)).toEqual({ id: ID_A, createdAt: NOW.getTime() });
    const third = browser({ store: first.store, crypto: secondCrypto, now: NOW.getTime() + LIFETIME });
    expect(third.payload().visitorId).toBe(ID_B);
    expect(secondCrypto.randomUUID).toHaveBeenCalledOnce();
  });
  it.each([
    'not-json', JSON.stringify({ id: 'someone@example.com', createdAt: NOW.getTime() }),
    JSON.stringify({ id: ID_B, createdAt: NOW.getTime() + 1 }),
    JSON.stringify({ id: ID_B, createdAt: NOW.getTime() - LIFETIME }),
  ])('replaces malformed, future or expired browser storage without sending it: %s', (initial) => {
    expect(browser({ store: storage(initial) }).payload().visitorId).toBe(ID_A);
  });
  it('omits identity when storage cannot be read without generating an unstable replacement', () => {
    const store = storage();
    store.getItem.mockImplementation(() => { throw new Error('blocked'); });
    const crypto = { randomUUID: vi.fn().mockReturnValueOnce(ID_A).mockReturnValue(ID_B) };
    const state = browser({ store, crypto });
    state.navigate('/about');
    expect(state.fetch).toHaveBeenCalledTimes(2);
    expect(state.fetch.mock.calls.map((_, index) => state.payload(index).visitorId)).toEqual([undefined, undefined]);
    expect(crypto.randomUUID).not.toHaveBeenCalled();
    expect(store.setItem).not.toHaveBeenCalled();
  });
  it('does not upload a newly generated identity if storage writing fails', () => {
    const store = storage();
    store.setItem.mockImplementation(() => { throw new Error('blocked'); });
    const state = browser({ store });
    state.navigate('/about');
    expect(state.fetch).toHaveBeenCalledTimes(2);
    expect(state.fetch.mock.calls.map((_, index) => state.payload(index).visitorId)).toEqual([undefined, undefined]);
    const existing = browser({ store: storage(JSON.stringify({ id: ID_B, createdAt: NOW.getTime() })) });
    existing.store.setItem.mockImplementation(() => { throw new Error('blocked'); });
    existing.navigate('/about');
    expect(existing.payload().visitorId).toBe(ID_B);
    expect(existing.store.setItem).not.toHaveBeenCalled();
  });
  it('renews an expired stored identity even on a long-lived page', () => {
    const crypto = { randomUUID: vi.fn().mockReturnValueOnce(ID_A).mockReturnValue(ID_B) };
    const state = browser({ crypto });
    state.navigate('/about');
    expect(state.payload().visitorId).toBe(ID_A);
    state.now.value += LIFETIME;
    state.navigate('/settings');
    expect(state.payload().visitorId).toBe(ID_B);
  });
  it('uses secure random bytes as the UUID fallback and sends only PV if no secure randomness exists', () => {
    const state = browser({ crypto: { getRandomValues: (bytes: Uint8Array) => bytes.fill(0) } });
    expect(normalizeAnalyticsVisitorId(state.payload().visitorId)).toBe('00000000-0000-4000-8000-000000000000');
    const unavailable = browser({ crypto: null });
    expect(unavailable.payload()).toEqual({ path: '/docs', referrer: 'https://github.com' });
    expect(unavailable.store.getItem).not.toHaveBeenCalled();
    const denied = browser({ crypto: { getRandomValues: () => { throw new Error('unavailable'); } } });
    expect(denied.payload()).not.toHaveProperty('visitorId');
  });
  it.each(['dnt', 'gpc'] as const)('honors %s before reading, generating or storing an identity', (privacy) => {
    const crypto = { randomUUID: vi.fn(() => ID_A) };
    const state = browser({ privacy, crypto });
    state.navigate('/about');
    expect(state.fetch).not.toHaveBeenCalled();
    expect(state.store.getItem).not.toHaveBeenCalled();
    expect(state.store.setItem).not.toHaveBeenCalled();
    expect(crypto.randomUUID).not.toHaveBeenCalled();
  });
});

describe('visitor aggregate persistence', () => {
  function database(overflow = false) {
    const inside = vi.fn(async (sql: string) => sql.startsWith('SELECT COUNT') && sql.includes('analytics_buckets') ? [{ count: overflow ? 2000 : 0, existing: 0 }] : []);
    const outside = vi.fn().mockResolvedValue([]);
    const transaction = vi.fn(async (work) => work({ query: inside }));
    return { inside, outside, transaction, service: new AnalyticsService(async () => ({ query: outside, transaction })) };
  }
  it('stores only the project-bound hash and final bucket membership in the PV transaction', async () => {
    const db = database();
    await db.service.record('site', '/docs', 'direct', NOW, undefined, ID_A.toUpperCase());
    await db.service.record('site', '/about', 'direct', new Date('2026-09-08T13:00:00Z'), undefined, ID_A);
    await db.service.record('other', '/docs', 'direct', NOW, undefined, ID_A);
    await db.service.record('site', '/docs', 'direct', NOW, undefined, ID_B);
    const calls = db.inside.mock.calls as unknown as [string, unknown[]][];
    const visits = calls.filter(([sql]) => sql.startsWith('INSERT IGNORE INTO `analytics_visitors`'));
    const buckets = calls.filter(([sql]) => sql.startsWith('INSERT INTO `analytics_buckets`'));
    expect(visits).toHaveLength(4);
    expect(visits[0][1]).toEqual(['site', '2026-09-07', buckets[0][1][3], createHash('sha256').update(JSON.stringify(['site', ID_A])).digest('hex')]);
    expect(visits[1][1][3]).toBe(visits[0][1][3]);
    expect(visits[2][1][3]).not.toBe(visits[0][1][3]);
    expect(visits[3][1][3]).not.toBe(visits[0][1][3]);
    expect(buckets.every(([, params]) => params.at(-1) === 1)).toBe(true);
    expect(buckets[0][0]).toContain('`identifiedPageViews` = `identifiedPageViews` + VALUES(`identifiedPageViews`)');
    expect(JSON.stringify(calls)).not.toContain(ID_A);
    expect(JSON.stringify(calls)).not.toContain(ID_B);
    expect(db.transaction).toHaveBeenCalledTimes(4);
  });
  it('keeps ID-less and invalid service events as PV without inventing visitor rows', async () => {
    const db = database();
    await db.service.record('site', '/docs', 'direct', NOW);
    await db.service.record('site', '/docs', 'direct', NOW, undefined, 'not-a-browser-id');
    const calls = db.inside.mock.calls as unknown as [string, unknown[]][];
    expect(calls.filter(([sql]) => sql.includes('analytics_visitors'))).toHaveLength(0);
    expect(calls.filter(([sql]) => sql.startsWith('INSERT INTO `analytics_buckets`')).map(([, params]) => params.at(-1))).toEqual([0, 0]);
  });
  it('uses the final hourly overflow bucket and cleans hashed membership with the same UTC cutoff', async () => {
    const db = database(true);
    await db.service.record('site', '/docs', 'direct', NOW, undefined, ID_A);
    const calls = db.inside.mock.calls as unknown as [string, unknown[]][];
    const bucket = calls.find(([sql]) => sql.startsWith('INSERT INTO `analytics_buckets`'))!;
    const visit = calls.find(([sql]) => sql.startsWith('INSERT IGNORE INTO `analytics_visitors`'))!;
    const hash = createHash('sha256').update(JSON.stringify(['overflow', 12])).digest('hex');
    expect(bucket[1][3]).toBe(hash);
    expect(bucket[1].slice(-2)).toEqual([1, 1]);
    expect(visit[1][2]).toBe(hash);
    expect(db.outside).toHaveBeenCalledWith('DELETE FROM `analytics_visitors` WHERE `day` < ?', ['2026-06-10']);
  });
  it('propagates failed membership writes so the shared PV transaction rolls back', async () => {
    const query = vi.fn(async (sql: string) => { if (sql.includes('INSERT IGNORE')) throw new Error('failed'); return []; });
    const outside = vi.fn();
    const transaction = vi.fn(async (work) => work({ query }));
    const service = new AnalyticsService(async () => ({ query: outside, transaction }));
    await expect(service.record('site', '/docs', 'direct', NOW, undefined, ID_A)).rejects.toThrow('failed');
    expect(outside).not.toHaveBeenCalled();
  });
});

describe('additive visitor migration', () => {
  const counter = { Field: 'identifiedPageViews', Type: 'bigint unsigned', Null: 'NO', Default: '0' };
  const columns = Object.entries({ project: 'varchar(128)', day: 'date', bucketHash: 'char(64)', visitorHash: 'char(64)' }).map(([Field, Type]) => ({ Field, Type, Null: 'NO', Collation: Field === 'day' ? null : 'ascii_bin' }));
  const indexes = [...['project', 'day', 'bucketHash', 'visitorHash'].map((Column_name, index) => ({ Column_name, Key_name: 'PRIMARY', Seq_in_index: index + 1, Non_unique: 0 })), { Column_name: 'day', Key_name: 'IDX_analytics_visitor_day', Seq_in_index: 1, Non_unique: 1 }];
  function queryable(initiallyUpgraded = false) {
    let upgraded = initiallyUpgraded;
    const query = vi.fn(async (sql: string) => {
      if (sql === ANALYTICS_IDENTIFIED_PAGE_VIEWS_ALTER) upgraded = true;
      if (sql === 'SHOW FULL COLUMNS FROM `analytics_buckets`') return [[...(upgraded ? [counter] : [])], []];
      if (sql === 'SHOW FULL COLUMNS FROM `analytics_visitors`') return [columns, []];
      if (sql.startsWith('SHOW INDEX')) return [indexes, []];
      if (sql.includes('information_schema')) return [[{ ENGINE: 'InnoDB' }], []];
      return [];
    });
    return { query };
  }
  it('adds a zero-default coverage counter once and creates only hashed membership', async () => {
    const db = queryable();
    await migrateAnalyticsVisitors(db);
    await migrateAnalyticsVisitors(db);
    expect(db.query.mock.calls.filter(([sql]) => sql === ANALYTICS_IDENTIFIED_PAGE_VIEWS_ALTER)).toHaveLength(1);
    expect(db.query.mock.calls[0][0]).toBe(ANALYTICS_VISITOR_SCHEMA_SQL);
    expect(ANALYTICS_VISITOR_SCHEMA_SQL).toContain('CREATE TABLE IF NOT EXISTS');
    expect(ANALYTICS_VISITOR_SCHEMA_SQL).not.toMatch(/visitorId|userAgent|ipAddress|sessionId/);
    expect(db.query.mock.calls.every(([sql]) => !/\b(DROP|DELETE|UPDATE)\b/.test(sql))).toBe(true);
  });
  it('accepts an already migrated schema and rejects incompatible counter/index/collation/engine', async () => {
    await expect(assertAnalyticsVisitorsSchema(queryable(true))).resolves.toBeUndefined();
    for (const invalid of [{ ...counter, Default: '1' }, { ...counter, Type: 'int unsigned' }, { ...counter, Null: 'YES' }]) {
      await expect(assertAnalyticsVisitorsSchema({ query: vi.fn().mockResolvedValue([invalid]) })).rejects.toThrow('identifiedPageViews');
    }
    await expect(assertAnalyticsVisitorsSchema({ query: vi.fn().mockResolvedValueOnce([counter]).mockResolvedValueOnce(columns.map(column => column.Field === 'visitorHash' ? { ...column, Collation: 'ascii_general_ci' } : column)) })).rejects.toThrow('binary visitorHash');
    await expect(assertAnalyticsVisitorsSchema({ query: vi.fn().mockResolvedValueOnce([counter]).mockResolvedValueOnce(columns).mockResolvedValueOnce(indexes.slice(0, 3)) })).rejects.toThrow('primary key');
    await expect(assertAnalyticsVisitorsSchema({ query: vi.fn().mockResolvedValueOnce([counter]).mockResolvedValueOnce(columns).mockResolvedValueOnce(indexes.slice(0, 4)) })).rejects.toThrow('day index');
    await expect(assertAnalyticsVisitorsSchema({ query: vi.fn().mockResolvedValueOnce([counter]).mockResolvedValueOnce(columns).mockResolvedValueOnce(indexes).mockResolvedValueOnce([{ ENGINE: 'MyISAM' }]) })).rejects.toThrow('InnoDB');
  });
});
