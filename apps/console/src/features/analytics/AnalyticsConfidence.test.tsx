// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AnalyticsConfidence } from './AnalyticsConfidence';
import { AnalyticsBrowserProvider, useAnalyticsBrowser } from './AnalyticsBrowserContext';
import { ApiError, getAnalyticsBrowserContext } from '../../utils/api';
import { browserVisitorId } from './browser-context';
vi.mock('../../utils/api', () => ({ getAnalyticsBrowserContext: vi.fn(), ApiError: class extends Error { status = 401; } }));
vi.mock('./browser-context', async importOriginal => ({ ...await importOriginal<object>(), browserVisitorId: vi.fn() }));
const evidence = { sharedDomain: 'example.com', clientIp: '192.0.2.10', network: { country: 'CN', region: 'CN-JS', city: 'Nanjing', operator: 'Example network' }, geolocation: { configured: true, available: true, provider: 'ipinfo' as const, queriedAt: '2026-09-19T01:02:03.000Z', cacheHit: true } };
const identity = 'shared:' + 'a'.repeat(64);
function IdentityProbe() { return <output data-testid="identity">{useAnalyticsBrowser().identity || 'none'}</output>; }
function show() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><AnalyticsBrowserProvider><AnalyticsConfidence onOpenRecords={() => {}} /><IdentityProbe /></AnalyticsBrowserProvider></QueryClientProvider>);
  return client;
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(browserVisitorId).mockResolvedValue(identity);
  vi.mocked(getAnalyticsBrowserContext).mockResolvedValue(evidence);
  vi.stubGlobal('location', { hostname: 'hachime.example.com', protocol: 'https:' });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
describe('browser verification and collection controls', () => {
  it('shows current collection state immediately and changes only the verified shared-domain setting', async () => {
    let cookie = '';
    vi.spyOn(document, 'cookie', 'get').mockImplementation(() => cookie);
    const writes = vi.spyOn(document, 'cookie', 'set').mockImplementation(value => { cookie = value.split(';')[0]; });
    show();
    fireEvent.click(await screen.findByRole('button', { name: '暂停本浏览器采集' }));
    expect(getAnalyticsBrowserContext).toHaveBeenCalledTimes(1);
    expect(writes).toHaveBeenLastCalledWith(expect.stringContaining('mofu_analytics_paused_v1=1; Max-Age=7776000; Domain=example.com; Path=/; SameSite=Lax; Secure'));
    expect(screen.getByText(/历史数据保留/)).toBeTruthy();
    cookie = 'mofu_analytics_paused_v1=0'; fireEvent(window, new Event('focus'));
    await screen.findByRole('button', { name: '暂停本浏览器采集' });
    cookie = 'mofu_analytics_paused_v1=1'; fireEvent(window, new Event('focus'));
    fireEvent.click(await screen.findByRole('button', { name: '恢复本浏览器采集' }));
    expect(writes).toHaveBeenLastCalledWith(expect.stringContaining('mofu_analytics_paused_v1=0;'));
    expect(screen.getByText(/IP 推测地区/)).toBeTruthy();
    expect(screen.getByText('192.0.2.10')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'IPinfo' }).getAttribute('href')).toBe('https://ipinfo.io/');
    expect(screen.getByText(/2026-09-19 09:02:03.*缓存/)).toBeTruthy();
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'IP 定位说明' }));
    expect(screen.getByText(/没有获取设备定位/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '本浏览器与采集说明' }));
    expect(screen.getByText(/无法区分同一浏览器中的手动操作与自动化验证/)).toBeTruthy();
  });
  it('hides cached network evidence and identity when authorization expires', async () => {
    const client = show();
    await screen.findByRole('button', { name: '查看本浏览器记录' });
    vi.mocked(getAnalyticsBrowserContext).mockRejectedValue(new ApiError('expired', 401));
    await act(() => client.refetchQueries({ queryKey: ['analytics-browser-context'] }));
    await waitFor(() => expect(screen.queryByText('192.0.2.10')).toBeNull());
    expect(screen.getByTestId('identity').textContent).toBe('none');
    expect(screen.queryByRole('button', { name: '暂停本浏览器采集' })).toBeNull();
    expect(screen.queryByRole('button', { name: '查看本浏览器记录' })).toBeNull();
  });
  it('labels retained network evidence as old after a failed refresh', async () => {
    const client = show();
    await screen.findByRole('button', { name: '查看本浏览器记录' });
    vi.mocked(getAnalyticsBrowserContext).mockRejectedValue(new Error('offline'));
    await act(() => client.refetchQueries({ queryKey: ['analytics-browser-context'] }));
    await screen.findByText(/上次 IP 推测地区/);
    expect(screen.getByText('上次成功核对')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '暂停本浏览器采集' })).toBeNull();
  });
  it('never enables identity matching or cookie controls for an unrelated domain', async () => {
    vi.mocked(getAnalyticsBrowserContext).mockResolvedValue({ ...evidence, sharedDomain: 'other.example.com' });
    show();
    await screen.findByText(/没有可匹配的共享 ID/);
    expect(browserVisitorId).not.toHaveBeenCalled();
    expect(screen.getByTestId('identity').textContent).toBe('none');
    expect(screen.queryByRole('button', { name: '暂停本浏览器采集' })).toBeNull();
  });
  it('ignores a late identity result after a newer verification changes the domain', async () => {
    let resolve!: (value: string) => void;
    vi.mocked(browserVisitorId).mockReturnValueOnce(new Promise<string>(done => { resolve = done; }));
    const client = show();
    await waitFor(() => expect(browserVisitorId).toHaveBeenCalledTimes(1));
    vi.mocked(getAnalyticsBrowserContext).mockResolvedValue({ ...evidence, sharedDomain: null });
    await act(() => client.refetchQueries({ queryKey: ['analytics-browser-context'] }));
    await screen.findByText(/没有可匹配的共享 ID/);
    await act(async () => resolve(identity));
    expect(screen.getByTestId('identity').textContent).toBe('none');
    expect(screen.queryByRole('button', { name: '查看本浏览器记录' })).toBeNull();
  });
});

it.each([undefined, { configured: false, available: false, provider: null, queriedAt: null, cacheHit: false }, { configured: true, available: false, provider: 'ipwhois' as const, queriedAt: null, cacheHit: false }])('does not present network location as verified when API evidence is absent or unavailable', async geolocation => {
  vi.mocked(getAnalyticsBrowserContext).mockResolvedValue({ ...evidence, geolocation });
  show();
  await screen.findByText('IP 推测地区：未知');
  expect(screen.queryByText('南京', { exact: true })).toBeNull();
  expect(screen.queryByText('Example network')).toBeNull();
  expect(screen.queryByRole('link', { name: 'IPinfo' })).toBeNull();
  expect(screen.queryByRole('link', { name: 'IPWhois' })).toBeNull();
});
it('links to the current request IP rather than allowing ipwhois to detect a different exit', async () => {
  vi.mocked(getAnalyticsBrowserContext).mockResolvedValue({ ...evidence, clientIp: '27.38.171.100', geolocation: { ...evidence.geolocation, provider: 'ipwhois' } });
  show();
  await screen.findByText(/IP 推测地区/);
  const link = screen.getByRole('link', { name: '在 ipwho.is 核对这个 IP' });
  expect(link.getAttribute('href')).toBe('https://ipwho.is/27.38.171.100?lang=zh-CN&fields=ip,success,country_code,region,city,connection');
  expect(link.getAttribute('rel')).toBe('noopener noreferrer');
});
it('shows the visitor and trusted CDN connection separately and links only the visitor IP', async () => {
  const clientIp = '2408:8256:2e83:1575:301d:3961:d895:18e3';
  vi.mocked(getAnalyticsBrowserContext).mockResolvedValue({ ...evidence, clientIp, clientIpSource: 'aliyun-cdn', connectionIp: '59.83.224.43', geolocation: { ...evidence.geolocation, provider: 'ipwhois' } });
  show(); await screen.findByText(/IP 推测地区/);
  expect(screen.getByText(clientIp)).toBeTruthy();
  expect(screen.getByText('59.83.224.43')).toBeTruthy();
  expect(screen.getByText(/阿里云 CDN · 已验证/)).toBeTruthy();
  expect(screen.getByRole('link', { name: '在 ipwho.is 核对这个 IP' }).getAttribute('href')).toContain(encodeURIComponent(clientIp));
});
it('shows complete identity, IP and API source without expanding help', async () => {
  show(); await screen.findByRole('button', { name: '查看本浏览器记录' });
  expect(screen.getByRole('link', { name: 'IPinfo' }).closest('details')).toBeNull();
  expect(screen.getByText(identity, { selector: 'code' }).closest('details')).toBeNull();
  expect(screen.getByText('192.0.2.10').closest('details')).toBeNull();
  expect(screen.getByLabelText('本次网络路径')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'IP 定位说明' }).getAttribute('aria-expanded')).toBe('false');
  expect(screen.queryByRole('tooltip')).toBeNull();
});
