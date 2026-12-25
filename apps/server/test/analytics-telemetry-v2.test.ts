import { runInNewContext } from 'node:vm';
import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
vi.mock('../src/config/database', () => ({ ensureDataSourceInitialized: vi.fn() }));
vi.mock('../src/config/env', () => ({ getEnvironment: () => ({ analyticsEnabled: true, releaseRootDomain: 'sites.example' }) }));
import { classifyAnalyticsAgent, classifyAnalyticsAppContainer } from '../src/analytics/enrichment';
import { createAnalyticsRouter } from '../src/analytics/routes';
import { normalizeAnalyticsAppReferrer } from '../src/analytics/source';
import {
  normalizeAnalyticsEngagement,
  normalizeAnalyticsError,
  normalizeAnalyticsEventProps,
  normalizeAnalyticsReferrerUrl,
  normalizeAnalyticsUtm,
  normalizeAnalyticsVitals,
  normalizeProjectAnalyticsConfig,
} from '../src/analytics/telemetry';
import {
  computePercentile,
  readAcquisitionReport,
  readQualityReport,
  readReleaseComparison,
} from '../src/analytics/telemetry-service';
import { buildAnalyticsTracker, injectAnalyticsTracker } from '../src/analytics/tracker';
import {
  assertAnalyticsTelemetrySchema,
  migrateAnalyticsTelemetry,
  TELEMETRY_TABLE_DEFINITIONS,
} from '../src/migrations/analytics-telemetry';

describe('Telemetry v2 normalizers and privacy guardrails', () => {
  it('normalizes full UTM parameters while normalizing known aliases and keeping custom slugs', () => {
    expect(normalizeAnalyticsUtm({
      source: 'Twitter',
      medium: 'Social',
      campaign: 'Launch-v2',
      content: 'hero_cta',
      term: 'frontend console',
    })).toEqual({
      source: 'x.com',
      medium: 'social',
      campaign: 'launch-v2',
      content: 'hero_cta',
      term: 'frontend-console',
    });

    expect(normalizeAnalyticsUtm({ source: 'my-indie-newsletter', campaign: 'issue-42' })).toEqual({
      source: 'my-indie-newsletter',
      campaign: 'issue-42',
    });

    expect(normalizeAnalyticsUtm({ source: 'https://evil.example/path' })).toBeNull();
    expect(normalizeAnalyticsUtm({ source: 'user@example.com' })).toBeNull();
    expect(normalizeAnalyticsUtm({ source: 'a'.repeat(40) })).toBeNull();
  });

  it('retains sanitized external referrer paths while stripping query, credentials, localhost, and sensitive segments', () => {
    expect(
      normalizeAnalyticsReferrerUrl('https://user:pass@github.com:443/acme-labs/mofu/releases?token=123#top', 'site.example'),
    ).toBe('https://github.com/acme-labs/mofu/releases');

    expect(
      normalizeAnalyticsReferrerUrl('https://forum.example/users/alice/tokens/secret-value/post', 'site.example'),
    ).toBe('https://forum.example/users/:id/tokens/:id/post');

    expect(normalizeAnalyticsReferrerUrl('https://site.example/docs', 'site.example')).toBeNull();
    expect(normalizeAnalyticsReferrerUrl('http://localhost:3000/test', 'site.example')).toBeNull();
    expect(normalizeAnalyticsReferrerUrl('http://192.168.1.2/admin', 'site.example')).toBeNull();
  });

  it.each([
    'TelegramBot (like TwitterBot)', 'Discordbot/2.0', 'MicroMessenger/8.0 HeadlessChrome/126',
    'Lark/7.12.0 Google-InspectionTool', 'QQ/8.9 Slack/4.0 Chrome-Lighthouse',
  ])('never attributes identified automation to a social app: %s', ua => {
    expect(classifyAnalyticsAgent(ua)).toMatchObject({ device: 'bot', browser: 'bot' });
    expect(classifyAnalyticsAppContainer(ua)).toBe('none');
  });

  it.each(['BytedanceWebview/d8a21c6', 'ByteLocale/en', 'NewsArticle/9', 'MQQBrowser/12', 'discover/5'])(
    'does not infer a specific app from an ambiguous token: %s', token => {
      expect(classifyAnalyticsAppContainer('Mozilla/5.0 (Linux; Android) ' + token)).toBe('none');
    },
  );

  it('classifies common in-app WebView containers accurately', () => {
    expect(classifyAnalyticsAppContainer('Mozilla/5.0 (iPhone) MicroMessenger/8.0.47 NetType/WIFI')).toBe('wechat');
    expect(classifyAnalyticsAppContainer('Mozilla/5.0 (iPhone) Xiaohongshu/8.12')).toBe('xiaohongshu');
    expect(classifyAnalyticsAppContainer('Mozilla/5.0 (Linux; Android 14) Weibo (iPhone)')).toBe('weibo');
    expect(classifyAnalyticsAppContainer('Mozilla/5.0 (iPhone) BytedanceWebview/d8a21c6 Aweme/31')).toBe('douyin');
    expect(classifyAnalyticsAppContainer('Mozilla/5.0 MQQBrowser/12 QQ/8.9')).toBe('qq');
    expect(classifyAnalyticsAppContainer('Telegram/10.2')).toBe('telegram');
    expect(classifyAnalyticsAppContainer('Discord/200')).toBe('discord');
    expect(classifyAnalyticsAppContainer('Mozilla/5.0 (Macintosh) Lark/7.12.0')).toBe('feishu');
    expect(classifyAnalyticsAppContainer('Mozilla/5.0 (Windows NT 10.0) Chrome/126.0 Safari/537.36')).toBe('none');
  });

  it('accepts expanded reviewed Android app packages while rejecting unknown ones', () => {
    expect(normalizeAnalyticsAppReferrer('android-app://com.reddit.frontpage/r/webdev?x=1')).toBe('android-app://com.reddit.frontpage');
    expect(normalizeAnalyticsAppReferrer('android-app://com.github.android/repos')).toBe('android-app://com.github.android');
    expect(normalizeAnalyticsAppReferrer('android-app://com.tencent.mm/share')).toBe('android-app://com.tencent.mm');
    expect(normalizeAnalyticsAppReferrer('android-app://com.unknown.spyware/x')).toBeNull();
  });

  it('validates bounded custom event props and rejects sensitive keys or nested values', () => {
    expect(normalizeAnalyticsEventProps({ placement: 'hero', step: 2, dark: true })).toEqual({
      placement: 'hero',
      step: 2,
      dark: true,
    });
    expect(normalizeAnalyticsEventProps({ user_token: 'abc' })).toBeNull();
    expect(normalizeAnalyticsEventProps({ email: 'a@b.com' })).toBeNull();
    expect(normalizeAnalyticsEventProps({ nested: { a: 1 } })).toBeNull();
    expect(normalizeAnalyticsEventProps({
      k1: '1', k2: '2', k3: '3', k4: '4', k5: '5', k6: '6', k7: '7', k8: '8', k9: '9',
    })).toBeNull();
  });

  it('validates engagement, vitals, and redacts sensitive details in JS errors', () => {
    expect(normalizeAnalyticsEngagement({ activeDurationMs: 12450.4, maxScrollDepth: 75, bounced: false })).toEqual({
      activeDurationMs: 12450,
      maxScrollDepth: 75,
      bounced: false,
    });
    expect(normalizeAnalyticsEngagement({ activeDurationMs: -1, maxScrollDepth: 50 })).toBeNull();

    expect(normalizeAnalyticsVitals({ ttfb: 120, fcp: 420, lcp: 1450, cls: 0.042, inp: 95 })).toEqual({
      ttfb: 120, fcp: 420, lcp: 1450, cls: 0.042, inp: 95,
    });
    expect(normalizeAnalyticsVitals({ lcp: 999_999 })).toBeNull();

    const err = normalizeAnalyticsError({
      name: 'TypeError',
      message: 'Failed fetch https://app.example/api?token=secret123 for alice@example.com',
      source: 'https://app.example/assets/main.js?v=1',
      line: 42,
      col: 10,
      firstInSession: true,
    });
    expect(err).not.toBeNull();
    expect(err!.message).toContain('https://app.example/api');
    expect(err!.message).not.toContain('secret123');
    expect(err!.message).not.toContain('alice@example.com');
    expect(err!.source).toBe('/assets/main.js');
    expect(err!.fingerprint).toHaveLength(64);
  });
});

describe('Tracker v2 browser execution', () => {
  function runTracker(options: {
    pathname?: string;
    search?: string;
    referrer?: string;
    releaseVersion?: number;
    rolloutVariant?: 'stable' | 'candidate' | 'preview';
    config?: Partial<ReturnType<typeof normalizeProjectAnalyticsConfig>>;
  } = {}) {
    const fetch = vi.fn().mockResolvedValue({ status: 204 });
    const listeners = new Map<string, Array<(e: any) => void>>();
    const docListeners = new Map<string, Array<(e: any) => void>>();
    const store = new Map<string, string>();
    const sessionStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
    };
    const localStorage = {
      getItem: (k: string) => store.get(`ls:${k}`) ?? null,
      setItem: (k: string, v: string) => { store.set(`ls:${k}`, v); },
    };
    const location = { origin: 'https://site.example', pathname: options.pathname ?? '/blog/post-1', search: options.search ?? '', protocol: 'https:', hostname: 'site.example' };
    const history = { pushState() {}, replaceState() {} };
    let now = Date.parse('2026-12-20T12:00:00Z');
    const windowObj: any = {
      sessionStorage,
      localStorage,
      innerWidth: 1280,
      innerHeight: 800,
      scrollY: 0,
      matchMedia: (q: string) => ({ matches: q.includes('dark') }),
      crypto: { randomUUID: () => '11111111-1111-4111-8111-111111111111' },
      performance: { getEntriesByType: () => [{ type: 'navigate', responseStart: 110 }] },
      addEventListener: (name: string, fn: (e: any) => void) => {
        const list = listeners.get(name) ?? []; list.push(fn); listeners.set(name, list);
      },
    };
    const documentObj: any = {
      referrer: options.referrer ?? '',
      visibilityState: 'visible',
      cookie: '',
      documentElement: { clientHeight: 800, scrollHeight: 2000, scrollTop: 0 },
      body: { scrollHeight: 2000, scrollTop: 0 },
      addEventListener: (name: string, fn: (e: any) => void) => {
        const list = docListeners.get(name) ?? []; list.push(fn); docListeners.set(name, list);
      },
    };
    const script = buildAnalyticsTracker([], null, {
      releaseVersion: options.releaseVersion,
      rolloutVariant: options.rolloutVariant,
      config: options.config,
    });
    runInNewContext(script, {
      window: windowObj,
      document: documentObj,
      location,
      history,
      fetch,
      URL,
      URLSearchParams,
      navigator: { doNotTrack: '0' },
      Date: { now: () => now },
    });
    return {
      fetch,
      windowObj,
      documentObj,
      advance(ms: number) { now += ms; },
      emitWindow(name: string, event: any) { for (const fn of listeners.get(name) ?? []) fn(event); },
      emitDoc(name: string, event: any) { for (const fn of docListeners.get(name) ?? []) fn(event); },
      payloads: () => fetch.mock.calls.map((call) => JSON.parse(call[1].body)),
    };
  }

  it('redacts private route parameters, signed URLs and error details before any network request', () => {
    const ctx = runTracker({pathname: '/reset/privateid'});
    ctx.windowObj.mofuAnalytics.track('help', 'https://docs.example/invite/privateid');
    ctx.emitWindow('error', {
      message: 'Unable to load https://site.example/auth/privateid?code=exampleone for alice@example.test token=exampletwo',
      filename: 'https://site.example/assets/code.js?key=examplethree#editor',
      error: { name: 'Error' },
    });
    const payloads=ctx.payloads();
    expect(payloads.map(p=>p.type)).toEqual(['pageview','event','error']);
    expect(JSON.stringify(payloads)).not.toMatch(/privateid|exampleone|exampletwo|examplethree|alice@|#editor/);
    expect(payloads[2].error.source).toBe('/assets/code.js');
  });

  it('captures release version, rollout variant, full UTM, sanitized referrerUrl, viewport, color scheme, custom props, engagement and deduplicated errors', () => {
    const ctx = runTracker({
      search: '?utm_source=v2ex&utm_medium=post&utm_campaign=launch',
      referrer: 'https://github.com/acme-labs/mofu?secret=1',
      releaseVersion: 19,
      rolloutVariant: 'candidate',
    });

    const first = ctx.payloads()[0];
    expect(first).toMatchObject({
      type: 'pageview',
      releaseVersion: 19,
      rolloutVariant: 'candidate',
      utm: { source: 'v2ex.com', medium: 'post', campaign: 'launch' },
      referrerUrl: 'https://github.com/acme-labs/mofu',
      viewportBucket: 'md',
      colorScheme: 'dark',
    });

    ctx.windowObj.mofuAnalytics.track('cta_click', 'https://docs.example/start', { placement: 'hero', step: 1 });
    expect(ctx.payloads().at(-1)).toMatchObject({
      type: 'event',
      eventName: 'cta_click',
      eventProps: { placement: 'hero', step: 1 },
    });

    // Trigger same JS error 4 times -> only first 3 sent, only 1st marked firstInSession
    for (let i = 0; i < 4; i++) {
      ctx.emitWindow('error', { error: { name: 'ReferenceError' }, message: 'foo is not defined', filename: 'https://site.example/app.js', lineno: 10, colno: 2 });
    }
    const errors = ctx.payloads().filter((p) => p.type === 'error');
    expect(errors).toHaveLength(3);
    expect(errors[0].error.firstInSession).toBe(true);
    expect(errors[1].error.firstInSession).toBe(false);

    // Advance active time and emit pagehide -> flushes engagement + TTFB vitals
    ctx.advance(5000);
    ctx.windowObj.scrollY = 1000;
    ctx.emitWindow('pagehide', {});
    const telemetry = ctx.payloads().find((p) => p.type === 'telemetry');
    expect(telemetry).toMatchObject({
      type: 'telemetry',
      releaseVersion: 19,
      rolloutVariant: 'candidate',
      engagement: { activeDurationMs: 5000, maxScrollDepth: 90, bounced: false },
      vitals: { ttfb: 110 },
    });
  });

  it('sends Web Vitals independently of engagement without using a behavior sequence number', () => {
    const ctx = runTracker({ config: { collectEngagement: false, collectVitals: true } });
    ctx.emitWindow('error', { message: 'Example' });
    ctx.windowObj.mofuAnalytics.track('download');
    ctx.emitWindow('pagehide', {});
    const telemetry = ctx.payloads().find(p => p.type === 'telemetry');
    expect(telemetry).toMatchObject({ vitals: { ttfb: 110 } });
    expect(telemetry).not.toHaveProperty('engagement');
    expect(ctx.payloads().filter(p => p.sequence).map(p => p.sequence)).toEqual([1, 2]);
  });

  it('skips HTML injection completely when project analytics config disables tracking', () => {
    const html = '<html><body>ok</body></html>';
    expect(injectAnalyticsTracker(html, [], null, { config: { enabled: false } })).toBe(html);
  });
});

describe('Telemetry v2 HTTP routes, reports and additive migration', () => {
  it('routes telemetry/error signals separately from PV/UV and serves admin-only reports', async () => {
    const record = vi.fn().mockResolvedValue(undefined);
    const recordSignal = vi.fn().mockResolvedValue(undefined);
    const acquisition = vi.fn().mockResolvedValue({ enabled: true, totals: { pageViews: 10 }, utmSources: [], utmCampaigns: [], referrerUrls: [], appContainers: [] });
    const quality = vi.fn().mockResolvedValue({ enabled: true, engagement: { pageViews: 10 }, vitals: {}, pages: [], viewports: [], colorSchemes: [], errors: [] });
    const releaseComparison = vi.fn().mockResolvedValue({ enabled: true, project: 'demo', stable: { pageViews: 8 }, candidate: { pageViews: 2 }, versions: [] });

    const app = express();
    app.use(express.json());
    app.use((req, res, next) => {
      if (req.get('authorization') === 'Bearer admin-ok') res.locals.controlPlaneRole = 'admin';
      next();
    });
    app.use('/api/v1/analytics', createAnalyticsRouter({
      resolveProject: async () => 'demo',
      canAccessProject: async () => true,
      enabled: () => true,
      service: {
        record,
        summary: vi.fn(),
        dashboard: vi.fn(),
        projectTrends: vi.fn(),
        recordSignal,
        acquisition,
        quality,
        releaseComparison,
      },
    }));

    await request(app)
      .post('/api/v1/analytics/collect')
      .set('Host', 'demo.example')
      .set('Origin', 'http://demo.example')
      .set('User-Agent', 'Mozilla/5.0 (iPhone) MicroMessenger/8.0.47')
      .send({
        path: '/docs',
        referrer: 'https://github.com',
        referrerUrl: 'https://github.com/acme-labs/mofu',
        utm: { source: 'x', medium: 'social', campaign: 'launch' },
        releaseVersion: 12,
        rolloutVariant: 'candidate',
        viewportBucket: 'sm',
        colorScheme: 'dark',
      })
      .expect(204);

    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0][7]).toMatchObject({
      releaseVersion: 12,
      rolloutVariant: 'candidate',
      appContainer: 'wechat',
      referrerUrl: 'https://github.com/acme-labs/mofu',
      utm: { source: 'x.com', medium: 'social', campaign: 'launch' },
      viewportBucket: 'sm',
      colorScheme: 'dark',
    });

    await request(app)
      .post('/api/v1/analytics/collect')
      .set('Host', 'demo.example')
      .set('Origin', 'http://demo.example')
      .send({
        path: '/docs',
        type: 'telemetry',
        releaseVersion: 12,
        rolloutVariant: 'candidate',
        engagement: { activeDurationMs: 8000, maxScrollDepth: 75, bounced: false },
        vitals: { lcp: 1200, cls: 0.02 },
      })
      .expect(204);

    expect(record).toHaveBeenCalledTimes(1);
    expect(recordSignal).toHaveBeenCalledTimes(1);
    expect(recordSignal.mock.calls[0][0]).toMatchObject({
      project: 'demo',
      releaseVersion: 12,
      rolloutVariant: 'candidate',
      engagement: { activeDurationMs: 8000, maxScrollDepth: 75, bounced: false },
      vitals: { lcp: 1200, cls: 0.02 },
    });

    // Preserve automated traffic and its link metadata without claiming an app open.
    await request(app)
      .post('/api/v1/analytics/collect')
      .set('Host', 'demo.example')
      .set('Origin', 'http://demo.example')
      .set('User-Agent', 'Discordbot/2.0 MicroMessenger/8.0')
      .send({ path: '/docs', releaseVersion: 12, utm: { source: 'newsletter' } })
      .expect(204);
    const bot = record.mock.calls[1];
    expect(bot[4]).toMatchObject({ device: 'bot', browser: 'bot' });
    expect(bot[4]).not.toHaveProperty('appContainer');
    expect(bot[7]).toMatchObject({ appContainer: 'none', utm: { source: 'newsletter' } });
    expect(JSON.stringify(bot)).not.toContain('Discordbot');

    // Rejects unauthenticated report reads
    await request(app).get('/api/v1/analytics/acquisition').expect(401);
    await request(app).get('/api/v1/analytics/quality').expect(401);
    await request(app).get('/api/v1/analytics/release-comparison?project=demo').expect(401);

    // Admin reads succeed
    await request(app).get('/api/v1/analytics/acquisition').set('Authorization', 'Bearer admin-ok').expect(200);
    await request(app).get('/api/v1/analytics/quality?project=demo&releaseVersion=12').set('Authorization', 'Bearer admin-ok').expect(200);
    await request(app).get('/api/v1/analytics/release-comparison?project=demo').set('Authorization', 'Bearer admin-ok').expect(200);
    await request(app).get('/api/v1/analytics/release-comparison').set('Authorization', 'Bearer admin-ok').expect(400);
  });

  it('computes percentiles and aggregates acquisition, quality, and release comparison reports accurately', async () => {
    expect(computePercentile([100, 200, 300, 400], 75)).toBe(300);

    const acqDb = {
      query: vi.fn().mockResolvedValue([
        { utmSource: 'x.com', utmMedium: 'social', utmCampaign: 'launch', appContainer: 'wechat', referrerHost: 'direct', referrerUrl: '', pageViews: 12, entries: 5, isOverflow: 0 },
        { utmSource: '', utmMedium: '', utmCampaign: '', appContainer: 'none', referrerHost: 'github.com', referrerUrl: 'https://github.com/acme-labs/mofu', pageViews: 8, entries: 4, isOverflow: 0 },
      ]),
    };
    const acq = await readAcquisitionReport(acqDb, { from: '2026-12-14', to: '2026-12-20', filters: { project: 'demo' } });
    expect(acq.totals).toMatchObject({ pageViews: 20, entries: 9, utmPageViews: 12, appContainerPageViews: 12, referrerUrlPageViews: 8 });
    expect(acq.appContainers[0]).toEqual({ container: 'wechat', pageViews: 12, entries: 5, unknownReferrerPageViews: 12 });
    expect(acq.referrerUrls[0].url).toBe('https://github.com/acme-labs/mofu');

    const qualDb = {
      query: vi.fn()
        .mockResolvedValueOnce([
          {
            releaseVersion: 10, rolloutVariant: 'stable', path: '/', device: 'desktop', viewportBucket: 'lg', colorScheme: 'light',
            pageViews: 100, engagementCount: 50, activeDurationMsSum: 600_000, scrollDepthSum: 3500, scroll50Count: 40, scroll90Count: 20, bounceCount: 10,
            ttfbCount: 2, ttfbSum: 300, ttfbGood: 2, fcpCount: 2, fcpSum: 1200, fcpGood: 2,
            lcpCount: 2, lcpSum: 3600, lcpGood: 2, clsCount: 2, clsSumScaled: 400, clsGood: 2,
            inpCount: 2, inpSum: 160, inpGood: 2, vitalsSamples: JSON.stringify({ lcp: [1500, 2100], inp: [60, 100] }),
          },
        ])
        .mockResolvedValueOnce([
          {
            project: 'demo', releaseVersion: 10, rolloutVariant: 'stable', fingerprint: 'abc', errorName: 'TypeError',
            errorMessage: 'boom', sourcePath: '/app.js', line: 1, col: 2, samplePath: '/', occurrences: 3, affectedSessions: 2,
            firstSeenAt: Date.parse('2026-12-20T00:00:00Z'), lastSeenAt: Date.parse('2026-12-20T01:00:00Z'),
          },
        ]),
    };
    const qual = await readQualityReport(qualDb, { from: '2026-12-14', to: '2026-12-20', filters: { project: 'demo' } });
    expect(qual.engagement).toMatchObject({ pageViews: 100, engagementSamples: 50, avgActiveDurationMs: 12000, avgScrollDepth: 70, bounceRate: 20 });
    expect(qual.vitals.lcp.p75).toBe(2100);
    expect(qual.errors).toHaveLength(1);

    const cmpDb = {
      query: vi.fn()
        .mockResolvedValueOnce([
          { releaseVersion: 10, rolloutVariant: 'stable', path: '/', pageViews: 80, engagementCount: 40, activeDurationMsSum: 400_000, scrollDepthSum: 2400, bounceCount: 8, lcpCount: 1, lcpSum: 1800, lcpGood: 1, vitalsSamples: JSON.stringify({ lcp: [1800] }) },
          { releaseVersion: 11, rolloutVariant: 'candidate', path: '/', pageViews: 20, engagementCount: 10, activeDurationMsSum: 150_000, scrollDepthSum: 800, bounceCount: 1, lcpCount: 1, lcpSum: 1200, lcpGood: 1, vitalsSamples: JSON.stringify({ lcp: [1200] }) },
        ])
        .mockResolvedValueOnce([
          { releaseVersion: 11, rolloutVariant: 'candidate', occurrences: 2, affectedSessions: 2 },
        ]),
    };
    const cmp = await readReleaseComparison(cmpDb, { project: 'demo', from: '2026-12-14', to: '2026-12-20' });
    expect(cmp.stable).toMatchObject({ version: 10, pageViews: 80, errorOccurrences: 0 });
    expect(cmp.candidate).toMatchObject({ version: 11, pageViews: 20, errorOccurrences: 2, errorRate: 10 });
    expect(cmp.versions.map((v) => v.version)).toEqual([11, 10]);
  });

  it('validates Telemetry v2 additive migration schema checks', async () => {
    const tables = new Map<string, { columns: any[]; indexes: any[] }>();
    for (const [table, sql, primary, extra] of TELEMETRY_TABLE_DEFINITIONS) {
      const columns = [...sql.matchAll(/^  `([^`]+)` (date|(?:var)?char\(\d+\)|(?:bigint|int|tinyint) unsigned)(?: CHARACTER SET \w+ COLLATE (\w+))? NOT NULL/gm)]
        .map((match) => ({ Field: match[1], Type: match[2], Collation: match[3], Null: 'NO', Default: '' }));
      const indexes = [
        ...primary.split(',').map((col, idx) => ({ Key_name: 'PRIMARY', Seq_in_index: idx + 1, Column_name: col, Non_unique: 0, Sub_part: null })),
        ...extra.flatMap((sig, gIdx) => sig.split(',').map((col, idx) => ({ Key_name: `IDX_${gIdx}`, Seq_in_index: idx + 1, Column_name: col, Non_unique: 1, Sub_part: null }))),
      ];
      tables.set(table, { columns, indexes });
    }
    const db = {
      query: vi.fn(async (sql: string) => {
        if (sql.startsWith('SHOW FULL COLUMNS FROM')) {
          const name = /`([^`]+)`/.exec(sql)![1];
          return tables.get(name)!.columns;
        }
        if (sql.startsWith('SHOW INDEX FROM')) {
          const name = /`([^`]+)`/.exec(sql)![1];
          return tables.get(name)!.indexes;
        }
        if (sql.includes('information_schema')) return [{ ENGINE: 'InnoDB' }];
        return [];
      }),
    };
    await migrateAnalyticsTelemetry(db);
    await assertAnalyticsTelemetrySchema(db);
    expect(db.query).toHaveBeenCalled();
  });
});
