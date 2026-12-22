// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { AnalyticsTraffic } from './AnalyticsTraffic';
import type { AnalyticsTraffic as Traffic } from '../../types';
const traffic: Traffic = {
  nonBots: { pageViews: 12, uniqueVisitors: 4, identifiedPageViews: 12, uvComplete: true },
  bots: { pageViews: 8, uniqueVisitors: 2, identifiedPageViews: 5, uvComplete: false },
  unclassified: { pageViews: 0, uniqueVisitors: 0, identifiedPageViews: 0, uvComplete: true },
};
afterEach(cleanup);
describe('traffic overview', () => {
  it('keeps partial bot UV separate from PV and draws PV proportions rather than adding overlapping UV', () => {
    render(<AnalyticsTraffic traffic={traffic} projectScoped={false} />);
    const bots = within(screen.getByLabelText('已识别机器人'));
    expect(bots.getByText('≥2')).toBeTruthy();
    expect(bots.getByText('项目 UV 合计')).toBeTruthy();
    expect(bots.getByText('占浏览量 40.0%')).toBeTruthy();
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '流量分类说明' }));
    expect(screen.getByText(/各组 UV 不能相加/)).toBeTruthy();
    const chart = screen.getByRole('img', { name: /浏览量构成/ });
    expect([...chart.querySelectorAll(':scope > rect')].map(rect => rect.getAttribute('width'))).toEqual(['600', '400', '0']);
    expect(screen.queryByText('6')).toBeNull();
  });
  it('shows missing bot identity as unrecorded and never as zero UV', () => {
    render(<AnalyticsTraffic projectScoped traffic={{ ...traffic, bots: { pageViews: 8, uniqueVisitors: null, identifiedPageViews: 0, uvComplete: false } }} />);
    const bots = within(screen.getByLabelText('已识别机器人'));
    expect(bots.getByText('未记录')).toBeTruthy();
    expect(bots.queryByText('0')).toBeNull();
    fireEvent.click(bots.getByRole('button', { name: '已识别机器人的 UV 覆盖说明' }));
    expect(screen.getByRole('tooltip').textContent).toContain('0% 的 PV 支持去重');
  });
  it('distinguishes a report without classification from an empty traffic period', () => {
    const view = render(<AnalyticsTraffic projectScoped />);
    expect(screen.getByText(/未知不代表机器人为零/)).toBeTruthy();
    const zero = Object.fromEntries(Object.keys(traffic).map(key => [key, { pageViews: 0, uniqueVisitors: 0, identifiedPageViews: 0, uvComplete: true }])) as Traffic;
    view.rerender(<AnalyticsTraffic projectScoped traffic={zero} />);
    expect(screen.getByText('当前范围暂无浏览量')).toBeTruthy();
    expect(screen.queryByText(/NaN|Infinity/)).toBeNull();
  });
});
