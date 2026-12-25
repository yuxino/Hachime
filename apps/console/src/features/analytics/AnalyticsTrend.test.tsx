// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AnalyticsHours, AnalyticsTrend } from './AnalyticsTrend';
import { dashboardFixture } from './analytics-fixture.test-data';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
describe('analytics chart interaction and counts', () => {
  it('reads the selected metric by touch and keyboard and drills into the selected date', () => {
    const data = dashboardFixture();
    data.daily = data.daily.map((day) => ({ ...day, uniqueVisitors: 3, previousUniqueVisitors: 2 }));
    const select = vi.fn();
    render(
      <AnalyticsTrend
        daily={data.daily}
        previousRange={data.previousRange}
        comparisonComplete
        showPrevious
        onShowPreviousChange={() => undefined}
        complete
        previousComplete
        metric="uv"
        onSelectDate={select}
      />,
    );
    const chart = screen.getByRole('slider', { name: '趋势日期' });
    vi.spyOn(chart, 'getBoundingClientRect').mockReturnValue({
      x: 10,
      y: 0,
      left: 10,
      top: 0,
      right: 1010,
      bottom: 230,
      width: 1000,
      height: 230,
      toJSON: () => ({}),
    });
    function touch(type: string, clientX: number) {
      const event = new MouseEvent(type, { bubbles: true, clientX });
      Object.defineProperty(event, 'pointerType', { value: 'touch' });
      fireEvent(chart, event);
    }
    touch('pointerdown', 52);
    expect(chart.getAttribute('aria-valuenow')).toBe('0');
    touch('pointermove', 1002);
    expect(chart.getAttribute('aria-valuenow')).toBe('6');
    touch('pointerup', 1002);
    touch('pointermove', 52);
    expect(chart.getAttribute('aria-valuenow')).toBe('6');
    fireEvent.keyDown(chart, { key: 'Home' });
    fireEvent.keyDown(chart, { key: 'ArrowRight' });
    expect(chart.getAttribute('aria-valuetext')).toContain(`${data.daily[1].date}，当期 3 UV，前一周期 2 UV`);
    fireEvent.click(screen.getByRole('button', { name: '只看这一天' }));
    expect(select).toHaveBeenLastCalledWith(data.daily[1].date);
    const table = screen.getByRole('table', { name: '每日访问明细' });
    expect(table.closest('details')).toBeNull();
    expect(within(table).getAllByRole('row')[1].textContent).toContain(data.daily.at(-1)!.date);
    fireEvent.click(within(table).getByRole('button', { name: `只看 ${data.daily[2].date}` }));
    expect(select).toHaveBeenLastCalledWith(data.daily[2].date);
  });
  it('shows a single-day point, supports bars and omits unrequested prior values', () => {
    const data = dashboardFixture(),
      change = vi.fn();
    const { container } = render(
      <AnalyticsTrend
        daily={[data.daily[0]]}
        previousRange={data.previousRange}
        comparisonComplete={false}
        showPrevious={false}
        onShowPreviousChange={change}
        metric="pv"
      />,
    );
    expect(screen.getByRole('slider').querySelector('circle')?.getAttribute('cx')).toBe('512');
    expect(screen.getByRole('slider').getAttribute('aria-valuetext')).toContain('10 PV');
    expect(screen.getByRole('slider').getAttribute('aria-valuetext')).not.toContain('前一周期');
    fireEvent.click(screen.getByRole('button', { name: '柱形' }));
    expect(container.querySelectorAll('rect')).toHaveLength(1);
    fireEvent.click(screen.getByRole('checkbox', { name: '对比前一周期' }));
    expect(change).toHaveBeenCalledWith(true);
  });
  it('keeps missing UV as a gap and qualifies partial UV without changing PV', () => {
    const data = dashboardFixture();
    const daily = data.daily.slice(0, 3).map((day, index) => ({ ...day, uniqueVisitors: index === 1 ? null : 2 }));
    const { container } = render(
      <AnalyticsTrend
        daily={daily}
        previousRange={data.previousRange}
        comparisonComplete
        showPrevious={false}
        onShowPreviousChange={() => undefined}
        metric="uv"
      />,
    );
    const chart = screen.getByRole('slider');
    expect(chart.getAttribute('aria-valuetext')).toContain('≥2 UV');
    expect(container.querySelectorAll('path[stroke]')).toHaveLength(2);
    fireEvent.keyDown(chart, { key: 'ArrowLeft' });
    expect(chart.getAttribute('aria-valuetext')).toContain('当期 — UV');
    expect(chart.getAttribute('aria-valuetext')).not.toContain('当期 0 UV');
  });
});

describe('retained comparison boundaries', () => {
  it('does not draw an expired prior period as zero PV', () => {
    const data = dashboardFixture();
    render(
      <AnalyticsTrend
        daily={[data.daily[0]]}
        previousRange={{ from: '2020-01-01', to: '2020-01-01' }}
        comparisonComplete={false}
        showPrevious
        onShowPreviousChange={() => undefined}
        metric="pv"
      />,
    );
    expect(screen.getByRole('slider').getAttribute('aria-valuetext')).toContain('前一周期 — PV');
  });
});

it('starts hourly readings at the recorded peak, supports selection, curve/bar toggle, time bands and keeps unknown UV distinct from zero', () => {
  const data = dashboardFixture();
  const { rerender } = render(<AnalyticsHours hours={data.hours} range={data.range} metric="pv" />);
  expect(screen.getByText('已记录最高 12:00 · 100 PV')).toBeTruthy();
  expect(screen.getByRole('button', { name: '曲线' }).getAttribute('aria-pressed')).toBe('true');
  expect(screen.getByLabelText('全天四时段分布').textContent).toContain('下午');
  fireEvent.click(screen.getByRole('button', { name: '柱形' }));
  expect(screen.getByRole('button', { name: '柱形' }).getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(screen.getByRole('button', { name: '3:00 北京时间，0 PV' }));
  expect(screen.getByText('03:00 · 0 PV')).toBeTruthy();
  rerender(<AnalyticsHours key="uv" hours={data.hours} range={data.range} metric="uv" />);
  expect(screen.queryByText(/已记录最高/)).toBeNull();
  fireEvent.focus(screen.getByRole('button', { name: '12:00 北京时间，— UV' }));
  expect(screen.getByText('12:00 · — UV')).toBeTruthy();
});

it('never sums hourly visitors or assigns visitor shares to overlapping time bands', () => {
  const data = dashboardFixture();
  const hours = data.hours.map(item => ({
    ...item, pageViews: 10, uniqueVisitors: item.hour === 12 ? 8 : 4, uvComplete: true,
  }));
  const { rerender } = render(<AnalyticsHours hours={hours} range={data.range} metric="uv" />);
  const bands = within(screen.getByLabelText('全天四时段分布'));
  expect(bands.getByText('8')).toBeTruthy();
  expect(bands.getAllByText('4')).toHaveLength(3);
  expect(bands.queryByText(/%/)).toBeNull();
  expect(screen.getByText(/单小时 UV 峰值/)).toBeTruthy();

  rerender(<AnalyticsHours hours={hours} range={data.range} metric="pv" />);
  expect(bands.getAllByText('60')).toHaveLength(4);
  expect(bands.getAllByText('25%')).toHaveLength(4);
});

it('shows an unknown or lower bound for peak hourly visitors when coverage is incomplete', () => {
  const data = dashboardFixture();
  const hours = data.hours.map(({ hour }) => ({
    hour, pageViews: hour >= 18 ? 0 : 10, uniqueVisitors: hour >= 18 ? 0 : hour === 12 ? 6 : null, uvComplete: hour >= 18,
  }));
  render(<AnalyticsHours hours={hours} range={data.range} metric="uv" />);
  const bands = within(screen.getByLabelText('全天四时段分布'));
  expect(bands.getAllByText('—')).toHaveLength(2);
  expect(bands.getByText('≥6')).toBeTruthy();
  expect(bands.getByText('0')).toBeTruthy();
  expect(bands.queryByText(/%/)).toBeNull();
});
