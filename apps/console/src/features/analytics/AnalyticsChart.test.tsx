// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AnalyticsChart } from './AnalyticsChart';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
const dates = Array.from({ length: 7 }, (_, index) => `2026-09-0${index + 1}`);

describe('count chart scales', () => {
  it.each([0, 1, 3, 41, 199, 100000])('uses distinct whole-count ticks for a peak of %i', (peak) => {
    render(
      <AnalyticsChart
        dates={dates}
        series={[{ id: 'a', name: '项目 A', values: dates.map(() => peak), complete: true }]}
        metric="uv"
      />,
    );
    const labels = [...screen.getByRole('slider').querySelectorAll('text')].map((node) => node.textContent!);
    expect(new Set(labels).size).toBe(labels.length);
    expect(labels[0]).toBe('0');
    if (peak < 1000) {
      expect(labels.every((label) => Number.isInteger(Number(label)))).toBe(true);
      expect(Number(labels.at(-1))).toBeGreaterThanOrEqual(peak);
    }
  });

  it('centers grouped bars on their date guide and selects dates within their own bands', () => {
    render(
      <AnalyticsChart
        dates={dates}
        series={[
          { id: 'a', name: '项目 A', values: dates.map(() => 41), complete: true },
          { id: 'b', name: '项目 B', values: dates.map(() => 27), complete: true },
        ]}
        metric="uv"
      />,
    );
    const chart = screen.getByRole('slider');
    fireEvent.click(screen.getByRole('button', { name: '柱形' }));
    expect(chart.querySelectorAll('circle')).toHaveLength(0);
    const bars = [...chart.querySelectorAll('rect')];
    const first = bars[6],
      last = bars[13];
    const center =
      (Number(first.getAttribute('x')) + Number(last.getAttribute('x')) + Number(last.getAttribute('width')) + 1) / 2;
    const guide = chart.querySelector('line[x1][x2][stroke-dasharray="3 4"]')!;
    expect(Number(guide.getAttribute('x1'))).toBeCloseTo(center);
    expect(Number(bars[0].getAttribute('x'))).toBeGreaterThan(48);
    expect(Number(last.getAttribute('x')) + Number(last.getAttribute('width'))).toBeLessThan(976);
    vi.spyOn(chart, 'getBoundingClientRect').mockReturnValue({ left: 0, width: 1000 } as DOMRect);
    fireEvent(chart, new MouseEvent('pointerdown', { bubbles: true, clientX: 48 + (976 - 48) * 0.1 }));
    expect(chart.getAttribute('aria-valuenow')).toBe('0');
    fireEvent(chart, new MouseEvent('pointermove', { bubbles: true, clientX: 48 + (976 - 48) * 0.16 }));
    expect(chart.getAttribute('aria-valuenow')).toBe('1');
    fireEvent.click(screen.getByRole('button', { name: '折线' }));
    expect(chart.querySelectorAll('circle')).toHaveLength(2);
  });

  it('labels a single day once', () => {
    render(
      <AnalyticsChart
        dates={[dates[0]]}
        series={[{ id: 'a', name: '项目 A', values: [1] }]}
        metric="pv"
        onSelectDate={vi.fn()}
      />,
    );
    expect(screen.getByLabelText('趋势日期刻度').children).toHaveLength(1);
    expect(screen.getByLabelText('趋势日期刻度').textContent).toBe('09-01');
    expect(screen.queryByRole('button', { name: '只看这一天' })).toBeNull();
  });
});
