// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { AnalyticsLocationEvidence } from './AnalyticsLocationEvidence';
afterEach(cleanup);
it.each([['ipinfo', 'IPinfo'], ['ipwhois', 'IPWhois']] as const)('shows actual recheck provenance from %s separately from visit time', (geoSource, name) => {
  render(<AnalyticsLocationEvidence ip="192.0.2.10" occurredAt="2026-09-16T02:00:00.000Z" context={{ city: 'Nanjing', country: 'CN', geoSource, geoQueriedAt: '2026-09-19T01:02:03.000Z' }} />);
  expect(screen.queryByText(/查询时间/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'IP 来源与查询详情' }));
  expect(screen.getByText(`查询来源：${name}`)).toBeTruthy();
  expect(screen.getByText(/查询时间：2026-09-19 09:02:03/)).toBeTruthy();
  expect(screen.getByText(/访问记录时间：2026-09-16 10:00:00/)).toBeTruthy();
  expect(screen.getByText(/查询时间可能晚于访问时间/)).toBeTruthy();
});
it('does not label legacy geography as verified or borrow the current browser lookup', () => {
  render(<AnalyticsLocationEvidence ip="192.0.2.10" context={{ city: 'Nanjing', country: 'CN' }} />);
  expect(screen.getByText('来源未核验')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'IP 来源与查询详情' }));
  expect(screen.getByText(/查询依据未记录/)).toBeTruthy();
  expect(screen.queryByRole('link', { hidden: true })).toBeNull();
});
it.each(['27.38.171.100', '2400:8902::f03c:95ff:fe12:1234'])('links the full recorded IP %s without automatic exit detection', ip => {
  render(<AnalyticsLocationEvidence ip={ip} context={{ geoSource: 'ipwhois', geoQueriedAt: '2026-09-19T01:02:03.000Z' }} />);
  const link = screen.getByRole('link', { name: '在 ipwho.is 核对这个 IP', hidden: true });
  expect(link.getAttribute('href')).toBe(`https://ipwho.is/${encodeURIComponent(ip)}?lang=zh-CN&fields=ip,success,country_code,region,city,connection`);
  expect(link.getAttribute('target')).toBe('_blank');
  expect(link.getAttribute('rel')).toBe('noopener noreferrer');
});
it.each([null, '', 'unknown', '999.1.2.3', '01.2.3.4', '1.2.3.4/path', '2001:db8::xyz', 'fe80::1%en0'])('does not create a lookup link for missing or malformed IP %s', ip => {
  render(<AnalyticsLocationEvidence ip={ip} context={{ geoSource: 'ipwhois', geoQueriedAt: '2026-09-19T01:02:03.000Z' }} />);
  expect(screen.queryByRole('link', { name: '在 ipwho.is 核对这个 IP', hidden: true })).toBeNull();
});
it.each(['unknown', 'ipinfo', undefined] as const)('does not claim ipwhois provenance for source %s', geoSource => {
  render(<AnalyticsLocationEvidence ip="27.38.171.100" context={{ geoSource, geoQueriedAt: '2026-09-19T01:02:03.000Z' }} />);
  expect(screen.queryByRole('link', { name: '在 ipwho.is 核对这个 IP', hidden: true })).toBeNull();
});
it('preserves historical CDN node evidence without presenting its city or offering visitor IP validation', () => {
  render(<AnalyticsLocationEvidence ip={null} context={{ clientIpSource: 'cdn-node', connectionIp: '59.83.224.43', country: 'CN', city: 'Nanjing', geoSource: 'ipwhois', geoQueriedAt: '2026-09-19T01:02:03.000Z' }} />);
  expect(screen.queryByText('59.83.224.43')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'IP 来源与查询详情' }));
  expect(screen.getByText('59.83.224.43')).toBeTruthy();
  expect(screen.getAllByText(/访客 IP 未记录/).length).toBeGreaterThan(0);
  expect(screen.queryByText(/南京/)).toBeNull();
  expect(screen.queryByRole('link', { hidden: true })).toBeNull();
});
it('keeps the original node address for legacy responses and marks unverified sources explicitly', () => {
  const view = render(<AnalyticsLocationEvidence ip="59.83.224.43" context={{ clientIpSource: 'cdn-node' }} />);
  expect(screen.queryByText('59.83.224.43')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'IP 来源与查询详情' }));
  expect(screen.getByText('59.83.224.43')).toBeTruthy();
  view.rerender(<AnalyticsLocationEvidence ip="59.83.224.43" context={{ clientIpSource: 'legacy-unverified', geoSource: 'ipwhois', geoQueriedAt: '2026-09-19T01:02:03.000Z' }} />);
  expect(screen.getByText(/历史 IP 来源未核验/)).toBeTruthy();
  expect(screen.queryByRole('link', { hidden: true })).toBeNull();
});
it('separates trusted CDN visitor IPv6 from its full connection IP', () => {
  const ip = '2408:8256:2e83:1575:301d:3961:d895:18e3';
  render(<AnalyticsLocationEvidence ip={ip} context={{ clientIpSource: 'aliyun-cdn', connectionIp: '59.83.224.43', geoSource: 'ipwhois', geoQueriedAt: '2026-09-19T01:02:03.000Z' }} />);
  expect(screen.getByText(ip)).toBeTruthy();
  expect(screen.queryByText('59.83.224.43')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'IP 来源与查询详情' }));
  expect(screen.getByText('59.83.224.43')).toBeTruthy();
  expect(screen.getByText(/阿里云 CDN · 已验证/)).toBeTruthy();
  expect(screen.getByRole('link', { name: '在 ipwho.is 核对这个 IP', hidden: true }).getAttribute('href')).toContain(encodeURIComponent(ip));
});
it('keeps the full IP visible and puts read-only provenance inside the info icon', () => {
  render(<AnalyticsLocationEvidence ip="27.38.171.100" context={{ clientIpSource: 'direct', geoSource: 'ipwhois', geoQueriedAt: '2026-09-19T01:02:03.000Z' }} />);
  expect(screen.getByText('27.38.171.100').closest('details')).toBeNull();
  expect(screen.queryByText(/查询时间/)).toBeNull();
  expect(screen.queryByText(/IP 来源：直连/)).toBeNull();
  expect(screen.queryByRole('tooltip')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'IP 来源与查询详情' }));
  const tip = screen.getByRole('tooltip');
  expect(tip.textContent).toContain('27.38.171.100');
  expect(tip.textContent).toContain('查询来源：IPWhois');
  expect(tip.textContent).toContain('查询时间：2026-09-19 09:02:03');
  expect(tip.querySelector('a, button')).toBeNull();
});
