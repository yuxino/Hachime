// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { RolloutComparisonCard } from '../rollout/RolloutComparisonCard';
import { VersionTelemetryPanel } from '../projects/VersionTelemetryPanel';
import { AnalyticsAttribution } from './AnalyticsAttribution';
import { AnalyticsAcquisitionPanel } from './AnalyticsAcquisitionPanel';
import { AnalyticsQualityPanel } from './AnalyticsQualityPanel';

const range = { from: '2026-12-14', to: '2026-12-20' };
const filters = { ...range, project: 'sora' };
const base = { range, filters: { project: 'sora' }, timezone: 'UTC', enabled: true };
const vital = { samples: 0, p50: null, p75: null, p95: null, goodRate: null };
const empty = {
  ...base, pages: [], viewports: [], colorSchemes: [], errors: [],
  engagement: { pageViews: 0, engagementSamples: 0, avgActiveDurationMs: null, avgScrollDepth: null, scroll50Rate: null, scroll90Rate: null, bounceRate: null },
  vitals: { ttfb: vital, lcp: vital, fcp: vital, inp: vital, cls: vital },
};
const common = { pageViews: 0, errorOccurrences: 0, errorRate: null, vitals: {} };
const comparison = { ...base, project: 'sora', stable: { ...common, variant: 'stable', version: 3 },
  candidate: { ...common, variant: 'candidate', version: 4, pageViews: 100, errorOccurrences: 2, errorRate: 2 } };
function show(node: ReactNode, data: unknown) {
  const request = vi.fn(async () => Response.json({ code: 0, data }));
  vi.stubGlobal('fetch', request);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
  return request;
}
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-20T19:00:00Z')); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it('does not return a global quality or acquisition report for unsupported geographical filters', async () => {
  const scope = { ...filters, city: '深圳' };
  const request = show(<><AnalyticsQualityPanel filters={scope} /><AnalyticsAcquisitionPanel filters={scope} /></>, empty);
  expect(screen.getAllByText(/不支持.*城市/)).toHaveLength(2);
  expect(request).not.toHaveBeenCalled();
});

it('never labels project-wide errors as page or device errors', async () => {
  show(<AnalyticsQualityPanel filters={{ ...filters, path: '/docs' }} />, {
    ...empty, filters: { ...base.filters, path: '/docs' }, engagement: { ...empty.engagement, pageViews: 1 },
    errors: [{ project: 'sora', fingerprint: 'example', errorMessage: 'outside scope', occurrences: 4 }],
  });
  expect(await screen.findByText('阅读参与度')).toBeTruthy();
  expect(screen.queryByText('outside scope')).toBeNull();
  expect(screen.getByText(/异常.*不支持.*页面/)).toBeTruthy();
  expect(screen.getByText(/UTC/)).toBeTruthy();
});

it('omits out-of-scope exceptions even when the server alone marks them unavailable', async () => {
  show(<AnalyticsQualityPanel filters={filters} />, {
    ...empty, errorsUnavailable: true, engagement: { ...empty.engagement, pageViews: 1 },
    errors: [{ project: 'sora', fingerprint: 'example', errorMessage: 'unrelated', occurrences: 4 }],
  });
  expect(await screen.findByText('阅读参与度')).toBeTruthy();
  expect(screen.queryByText('unrelated')).toBeNull();
  expect(screen.getByText(/当前筛选.*异常/)).toBeTruthy();
});

it('does not invent a missing referrer count or discard content-only UTM tags', async () => {
  show(<AnalyticsAcquisitionPanel filters={filters} />, {
    ...base, totals: { pageViews: 4, utmPageViews: 1, appContainerPageViews: 0, referrerUrlPageViews: 0 },
    appContainers: [], referrerUrls: [], utmCampaigns: [],
  });
  expect(await screen.findByText(/未识别 HTTP 来源/)).toBeTruthy();
  expect(screen.getByText(/未识别 HTTP 来源/).textContent).toContain('—');
  expect(screen.getByText(/utm_content/)).toBeTruthy();
});

it('distinguishes an empty report from a missing schema and a disabled tracker', async () => {
  show(<AnalyticsQualityPanel filters={filters} />, empty);
  expect(await screen.findByText(/暂无体验样本/)).toBeTruthy();
  expect(screen.queryByText(/没有检测到/)).toBeNull();
  cleanup();
  show(<AnalyticsQualityPanel filters={filters} />, { ...empty, enabled: false, unavailableReason: 'schema' });
  expect(await screen.findByText(/统计表/)).toBeTruthy();
  expect(screen.queryByText(/未启用/)).toBeNull();
  cleanup();
  show(<AnalyticsAcquisitionPanel filters={filters} />, { ...base, enabled: false });
  expect(await screen.findByText(/未启用/)).toBeTruthy();
});

it('hides mismatched projects and never presents the previous scope as the requested report', async () => {
  show(<AnalyticsQualityPanel filters={filters} />, { ...empty, filters: { project: 'another' } });
  expect((await screen.findByRole('alert')).textContent).toContain('范围');
  expect(screen.queryByText('阅读参与度')).toBeNull();
});

it('omits credentials, parameters, fragments and mismatched hosts from external referrer links', async () => {
  const hosts = ['https://news.example.org/a?q=secret#private','https://name:password@news.example.org/b','https://other.example.org/','data:text/plain,private','https://127.0.0.1/private'];
  show(<AnalyticsAcquisitionPanel filters={filters} />, {
    ...base, totals: {pageViews: 4}, appContainers: [], utmCampaigns: [],
    referrerUrls: hosts.map(url => ({ url, host: url.includes('127.0.0.1') ? '127.0.0.1' : 'news.example.org', pageViews: 1 })),
  });
  fireEvent.click(await screen.findByRole('button', { name: /具体来源页/ }));
  expect(screen.getAllByRole('link').map(link => link.getAttribute('href'))).toEqual(['https://news.example.org/a']);
  expect(document.body.innerHTML).not.toMatch(/secret|private|password|other\.example/);
});

it('requests a UTC month for one version and shows vitals without PV or a fabricated good rate', async () => {
  const request = show(<VersionTelemetryPanel project="sora" version={4} />, {
    ...empty, range: { ...range, from: '2026-11-21' }, vitals: { ...empty.vitals, lcp: { ...vital, samples: 1, p75: 1350 } },
  });
  expect(await screen.findByText('1.35s')).toBeTruthy();
  expect(document.body.textContent).not.toContain('达标 0%');
  expect(document.body.textContent).toContain('UTC');
  expect(request).toHaveBeenCalledWith(expect.stringContaining('from=2026-11-21&to=2026-12-20&releaseVersion=4'), expect.anything());
});

it('does not treat an unknown stable baseline as zero when comparing variants', async () => {
  const request = show(<RolloutComparisonCard project="sora" stableVersion={3} candidateVersion={4} />, comparison);
  expect(await screen.findByText('v4')).toBeTruthy();
  expect(screen.queryByText('异常偏高')).toBeNull();
  expect(screen.getByText(/无法比较/)).toBeTruthy();
  expect(request).toHaveBeenCalledWith(expect.stringContaining('from=2026-12-14&to=2026-12-20&stableVersion=3&candidateVersion=4'), expect.anything());
});

it('keeps the comparison visible when analytics permission is denied, without disclosing the server message', async () => {
  const request = show(<RolloutComparisonCard project="sora" stableVersion={3} candidateVersion={4} />, comparison);
  await screen.findByText('v4');
  request.mockImplementation(async () => Response.json({ code: 403, message: 'private exception' }, { status: 403 }));
  fireEvent.click(await screen.findByRole('button', { name: '刷新灰度质量对比' }));
  await screen.findByRole('alert');
  expect(document.body.textContent).toContain('权限');
  expect(document.body.textContent).not.toMatch(/private exception|异常偏高/);
});

it('keeps referrer PV separate from link tags, search ranking and AI citations', async () => {
  const rows = [
    ['www.google.com', 4], ['docs.google.com', 5], ['mail.google.com', 6],
    ['chatgpt.com', 3], ['utm_source:chatgpt.com', 7], ['ref:google.com', 9],
  ] as const;
  const request = show(<AnalyticsAttribution filters={filters} />, {
    ...base, timezone: 'Asia/Shanghai', event: null, packages: false, eventNames: [],
    totals: { pageViews: 34, actions: 0, actionVisits: 0 },
    sources: rows.map(([referrer, pageViews]) => ({ referrer, pageViews, actions: 0, actionVisits: 0 })),
    coverage: { directViews: 0, directTagged: 0, directInApp: 0, captureLimited: false, moreSources: true },
  });
  const section = await screen.findByRole('region', { name: '搜索与 AI 来源' });
  expect(section.textContent).toContain('搜索引擎来源4 PV');
  expect(section.textContent).toContain('来源无法确认搜索词');
  expect(section.textContent).toContain('AI 助手来源3 PV');
  expect(section.textContent).toContain('SEO 展现与排名暂无数据');
  expect(section.textContent).toContain('GEO 引用暂无数据');
  expect(screen.getByText(/仅列操作次数前 20/)).toBeTruthy();
  expect(request).toHaveBeenCalledTimes(1);
});

it('distinguishes reported counts from percentile estimates, measured zero and missing data', async () => {
  show(<AnalyticsQualityPanel filters={filters} />, {
    ...empty,
    vitals: {
      ...empty.vitals,
      fcp: { ...vital, samples: 80, p50: 400, p75: 600, p95: 800 },
      cls: { ...vital, samples: 1, p50: 0, p75: 0, p95: 0 },
    },
  });
  expect(await screen.findByText('600ms')).toBeTruthy();
  expect(screen.getByText('0.000')).toBeTruthy();
  expect(screen.getAllByText('暂无数据')).toHaveLength(3);
  expect(screen.getByText('上报 80 次')).toBeTruthy();
  expect(screen.getByText(/分位数为采样估算值/)).toBeTruthy();
  expect(screen.queryByText(/80 份样本/)).toBeNull();
});

it.each([
  { project: 'sora', releaseVersion: 8 },
  { project: 'another', releaseVersion: 7 },
])('rejects mismatched error groups for $project v$releaseVersion and hides data on denial', async group => {
  const request = vi.fn()
    .mockResolvedValueOnce(Response.json({ code: 0, data: empty }))
    .mockResolvedValueOnce(Response.json({ code: 0, data: {
      ...empty, errors: [{ ...group, errorMessage: 'unrelated sample' }],
    } }))
    .mockResolvedValueOnce(Response.json({ message: 'internal reason' }, { status: 403 }));
  vi.stubGlobal('fetch', request);
  render(<QueryClientProvider client={new QueryClient()}><AnalyticsQualityPanel filters={filters} /></QueryClientProvider>);
  expect(await screen.findByText(/暂无体验样本/)).toBeTruthy();
  const change = (value: string) => {
    fireEvent.change(screen.getByLabelText('发布版本号'), { target: { value } });
    fireEvent.click(screen.getByRole('button', { name: '应用版本' }));
  };
  change('7');
  expect(await screen.findByText(/返回的统计范围/)).toBeTruthy();
  expect(screen.queryByText('unrelated sample')).toBeNull();
  change('9');
  expect(await screen.findByText(/没有访问权限/)).toBeTruthy();
  expect(screen.queryByText('internal reason')).toBeNull();
  expect(screen.queryByText('阅读参与度')).toBeNull();
});
