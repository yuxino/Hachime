import { useId, useState } from 'react';
import type { AnalyticsBreakdownMetric, AnalyticsDashboard } from '../../types';
import { rangeForDays, DAY } from './analytics-model';
import { AnalyticsChart, type ChartSeries } from './AnalyticsChart';
import { distributionLabel, distributionValue, uvValue } from './analytics-uv';
import { metricLabel, metricValue, number } from './analytics-metrics';
import { HelpTip } from '../../components/ui/HelpTip';

export function AnalyticsTrend({
  daily,
  previousRange,
  comparisonComplete,
  showPrevious,
  onShowPreviousChange,
  metric = 'pv',
  onMetricChange,
  complete = false,
  previousComplete = false,
  onSelectDate,
  projectScoped = true,
}: Pick<AnalyticsDashboard, 'daily' | 'previousRange'> & {
  comparisonComplete: boolean;
  showPrevious: boolean;
  onShowPreviousChange: (value: boolean) => void;
  metric?: AnalyticsBreakdownMetric;
  onMetricChange?: (metric: AnalyticsBreakdownMetric) => void;
  complete?: boolean;
  previousComplete?: boolean;
  onSelectDate?: (date: string) => void;
  projectScoped?: boolean;
}) {
  const retainedFrom = rangeForDays(90).from;
  const previousValues = daily.map((day, index) => {
    const previousDate = new Date(Date.parse(previousRange.from) + index * DAY).toISOString().slice(0, 10);
    if (previousDate < retainedFrom) return null;
    return metric === 'uv'
      ? day.previousPageViews === 0
        ? 0
        : (day.previousUniqueVisitors ?? null)
      : day.previousPageViews;
  });
  const series: ChartSeries[] = [
    { id: 'current', name: '当期', values: daily.map((day) => metricValue(day, metric)), complete },
  ];
  if (showPrevious)
    series.push({
      id: 'previous',
      name: '前一周期',
      values: previousValues,
      complete: comparisonComplete && previousComplete,
      previous: true,
    });
  return (
    <section aria-label="每日页面访问趋势" className="min-w-0">
      <header className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          <h2 className="text-sm font-semibold text-ink">访问趋势</h2>
          <HelpTip label="每日趋势说明">按北京时间逐日统计。{projectScoped ? '每日访客数分别去重，不能相加为整期 UV。' : '各项目每日访客数合计。'}UV 缺少完整覆盖时显示 ≥。</HelpTip>
          {showPrevious ? (
            <span className="ml-1 font-mono text-[10px] text-ink-tertiary">
              vs {previousRange.from.slice(5)}–{previousRange.to.slice(5)}{comparisonComplete ? '' : '（不完整）'}
            </span>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {onMetricChange ? <div className="analytics-segment" role="group" aria-label="趋势指标">
            <button type="button" aria-pressed={metric === 'pv'} onClick={() => onMetricChange('pv')}>浏览次数</button>
            <button type="button" aria-pressed={metric === 'uv'} onClick={() => onMetricChange('uv')}>访客数</button>
          </div> : null}
          <label className="flex min-h-8 cursor-pointer items-center gap-1.5 text-[11px] text-ink/65">
            <input
              type="checkbox"
              checked={showPrevious}
              onChange={(event) => onShowPreviousChange(event.target.checked)}
              className="h-3.5 w-3.5 accent-ink"
            />
            对比前一周期
          </label>
        </div>
      </header>
      <div className="grid gap-2">
      <div className="min-w-0"><AnalyticsChart
        compactLayout
        dates={daily.map((day) => day.date)}
        series={series}
        metric={metric}
        onSelectDate={onSelectDate}
      />
      </div>
      <div className="max-h-44 min-w-0 overflow-auto border-t border-edge/10 text-xs text-ink-secondary">
        <table className="w-full text-left tabular-nums" aria-label="每日访问明细">
          <thead className="sticky top-0 bg-canvas">
            <tr>
              <th className="py-2 font-medium">日期（北京时间）</th>
              <th className="py-2 text-right font-medium">当日 UV</th>
              <th className="py-2 text-right font-medium">当日 PV</th>
              {showPrevious ? <th className="py-2 text-right font-medium">前期 {metric.toUpperCase()}</th> : null}
            </tr>
          </thead>
          <tbody>
            {daily.map((day, index) => (
              <tr key={day.date} className="border-t border-edge/10">
                <td className="py-0.5 font-mono">
                  {onSelectDate && daily.length > 1 ? (
                    <button
                      type="button"
                      aria-label={`只看 ${day.date}`}
                      onClick={() => onSelectDate(day.date)}
                      className="min-h-11 underline underline-offset-4 sm:min-h-9"
                    >
                      {day.date}
                    </button>
                  ) : (
                    day.date
                  )}
                </td>
                <td className="text-right">{metricLabel(day.uniqueVisitors, 'uv', complete)}</td>
                <td className="text-right">{number.format(day.pageViews)}</td>
                {showPrevious ? (
                  <td className="text-right">
                    {metricLabel(previousValues[index], metric, comparisonComplete && previousComplete)}
                  </td>
                ) : null}
              </tr>
            )).reverse()}
          </tbody>
        </table>
      </div>
      </div>
    </section>
  );
}

const TIME_BANDS = [
  { key: 'dawn', label: '凌晨', range: '00–05', start: 0, end: 5 },
  { key: 'morning', label: '上午', range: '06–11', start: 6, end: 11 },
  { key: 'afternoon', label: '下午', range: '12–17', start: 12, end: 17 },
  { key: 'evening', label: '晚间', range: '18–23', start: 18, end: 23 },
] as const;

function buildSmoothCurve(points: { x: number; y: number }[]) {
  if (points.length === 0) return '';
  if (points.length === 1) return `M${points[0].x},${points[0].y}`;
  let d = `M${points[0].x.toFixed(1)},${points[0].y.toFixed(1)}`;
  for (let i = 0; i < points.length - 1; i += 1) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(points.length - 1, i + 2)];
    const c1x = p1.x + (p2.x - p0.x) / 6;
    const c1y = Math.min(Math.max(p1.y + (p2.y - p0.y) / 6, Math.min(p1.y, p2.y)), Math.max(p1.y, p2.y));
    const c2x = p2.x - (p3.x - p1.x) / 6;
    const c2y = Math.min(Math.max(p2.y - (p3.y - p1.y) / 6, Math.min(p1.y, p2.y)), Math.max(p1.y, p2.y));
    d += ` C${c1x.toFixed(1)},${c1y.toFixed(1)} ${c2x.toFixed(1)},${c2y.toFixed(1)} ${p2.x.toFixed(1)},${p2.y.toFixed(1)}`;
  }
  return d;
}

export function AnalyticsHours({
  hours,
  range,
  metric = 'uv',
}: Pick<AnalyticsDashboard, 'hours' | 'range'> & { metric?: AnalyticsBreakdownMetric }) {
  const [active, setActive] = useState<number | null>(null);
  const [kind, setKind] = useState<'curve' | 'bar'>('curve');
  const gradientId = useId().replace(/:/g, '');
  const numericValues = hours.map((item) => distributionValue(item, metric));
  const max = Math.max(1, ...numericValues.map((value) => value ?? 0));
  const totalPV = hours.reduce((sum, item) => sum + item.pageViews, 0);
  const peak = hours.reduce<(typeof hours)[number] | undefined>(
    (best, item) => ((distributionValue(item, metric) ?? 0) > (best ? (distributionValue(best, metric) ?? 0) : 0) ? item : best),
    undefined,
  );
  const selected = hours.find((item) => item.hour === active) ?? peak;
  const selectedIndex = selected ? hours.findIndex((item) => item.hour === selected.hour) : -1;

  const width = 960;
  const height = 148;
  const padX = 20;
  const padTop = 14;
  const padBottom = 10;
  const plotW = width - padX * 2;
  const plotH = height - padTop - padBottom;
  const pointX = (index: number) => padX + ((index + 0.5) / Math.max(1, hours.length)) * plotW;
  const pointY = (value: number | null) => padTop + plotH - ((value ?? 0) / max) * plotH;

  const segments: { x: number; y: number }[][] = [];
  let currentSegment: { x: number; y: number }[] = [];
  hours.forEach((item, index) => {
    const value = distributionValue(item, metric);
    if (value == null) {
      if (currentSegment.length) segments.push(currentSegment);
      currentSegment = [];
    } else {
      currentSegment.push({ x: pointX(index), y: pointY(value) });
    }
  });
  if (currentSegment.length) segments.push(currentSegment);

  const bands = TIME_BANDS.map((band) => {
    const rows = hours.filter(item => item.hour >= band.start && item.hour <= band.end);
    if (metric === 'pv') {
      const views = rows.reduce((sum, item) => sum + item.pageViews, 0);
      const share = totalPV ? Math.round(views / totalPV * 100) : 0;
      return { ...band, labelValue: number.format(views), ratio: share, detail: totalPV ? `${share}%` : '—', value: views };
    }
    // The same browser can appear in several hours. Only the highest hourly count is comparable.
    const complete = rows.length === band.end - band.start + 1 &&
      rows.every(item => item.uniqueVisitors != null && item.uvComplete === true);
    const highest = Math.max(0, ...rows.map(item => item.uniqueVisitors ?? 0));
    const labelValue = uvValue(highest || complete ? highest : null, complete);
    return { ...band, labelValue, ratio: highest / max * 100, detail: 'UV', value: highest };
  });
  const topBandValue = Math.max(...bands.map(item => item.value));

  const selectHourAt = (clientX: number, el: HTMLDivElement) => {
    const rect = el.getBoundingClientRect();
    if (!hours.length || rect.width <= 0) return;
    const ratio = (clientX - rect.left) / rect.width;
    const idx = Math.max(0, Math.min(hours.length - 1, Math.floor(ratio * hours.length)));
    setActive(hours[idx].hour);
  };

  return (
    <section className="flex h-full flex-col justify-between rounded-xl border border-edge/10 bg-canvas/45 p-3.5" aria-label="北京时间 小时访问分布">
      <header className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          <h2 className="text-sm font-semibold text-ink">24 小时活跃分布</h2>
          <HelpTip label="小时分布说明">
            {range.from} — {range.to} · {metric === 'uv'
              ? '按北京时间统计每天 00:00–23:00 的活跃分布。每个时段的 UV 跨日期去重，各时段不能相加。'
              : '按北京时间累加每天 00:00–23:00 的浏览量，直观展示全天高峰时段。'}
          </HelpTip>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <p className="rounded-md border border-edge/10 bg-panel px-2 py-1 font-mono text-[11px] font-medium text-ink shadow-[var(--card-shadow)]" aria-live="polite">
            {selected
              ? `${active === null ? '已记录最高 ' : ''}${String(selected.hour).padStart(2, '0')}:00 · ${distributionLabel(selected, metric)} ${metric.toUpperCase()}`
              : '悬停或点按时段查看数值'}
          </p>
          <div role="group" aria-label="时段图样式" className="analytics-segment">
            <button type="button" aria-pressed={kind === 'curve'} onClick={() => setKind('curve')}>曲线</button>
            <button type="button" aria-pressed={kind === 'bar'} onClick={() => setKind('bar')}>柱形</button>
          </div>
        </div>
      </header>

      <div className="relative">
        {kind === 'curve' ? (
          <div className="relative overflow-hidden rounded-lg border border-edge/10 bg-panel px-2 pb-1.5 pt-2">
            <div
              className="cursor-crosshair select-none"
              style={{ touchAction: 'pan-y' }}
              onPointerDown={(event) => selectHourAt(event.clientX, event.currentTarget)}
              onPointerMove={(event) => {
                if (event.buttons > 0 || event.pointerType === 'mouse') {
                  selectHourAt(event.clientX, event.currentTarget);
                }
              }}
            >
              <div className="relative">
                <svg viewBox={`0 0 ${width} ${height}`} className="block h-28 w-full sm:h-32" preserveAspectRatio="none" aria-hidden="true">
              <defs>
                <linearGradient id={`hours-area-${gradientId}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="rgb(var(--ink))" stopOpacity="0.16" />
                  <stop offset="100%" stopColor="rgb(var(--ink))" stopOpacity="0.01" />
                </linearGradient>
              </defs>
              {[0, 0.5, 1].map((ratio) => {
                const y = padTop + plotH * (1 - ratio);
                return (
                  <line
                    key={ratio}
                    x1={padX}
                    x2={width - padX}
                    y1={y}
                    y2={y}
                    stroke="rgb(var(--edge) / 0.1)"
                    strokeDasharray={ratio === 0 ? undefined : '3 5'}
                  />
                );
              })}
              {selectedIndex >= 0 ? (
                <line
                  x1={pointX(selectedIndex)}
                  x2={pointX(selectedIndex)}
                  y1={padTop}
                  y2={padTop + plotH}
                  stroke="rgb(var(--ink) / 0.28)"
                  strokeDasharray="3 4"
                />
              ) : null}
              {segments.map((segment, index) => {
                const linePath = buildSmoothCurve(segment);
                const first = segment[0];
                const last = segment[segment.length - 1];
                const areaPath = `${linePath} L${last.x.toFixed(1)},${(padTop + plotH).toFixed(1)} L${first.x.toFixed(1)},${(padTop + plotH).toFixed(1)} Z`;
                return (
                  <g key={index}>
                    <path d={areaPath} fill={`url(#hours-area-${gradientId})`} />
                    <path
                      d={linePath}
                      fill="none"
                      stroke="rgb(var(--ink))"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      vectorEffect="non-scaling-stroke"
                    />
                  </g>
                );
              })}
                </svg>
                {selectedIndex >= 0 && distributionValue(hours[selectedIndex], metric) != null ? (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-ink ring-2 ring-panel"
                    style={{
                      left: `${(pointX(selectedIndex) / width) * 100}%`,
                      top: `${(pointY(distributionValue(hours[selectedIndex], metric)) / height) * 100}%`,
                    }}
                  />
                ) : null}
              </div>
              <div className="mt-1 flex items-center justify-between px-1 font-mono text-[10px] text-ink-tertiary sm:hidden" aria-hidden="true">
                <span>00:00</span><span>06:00</span><span>12:00</span><span>18:00</span><span>23:00</span>
              </div>
            </div>
            <div className="mt-2 grid grid-cols-8 gap-1 sm:mt-1 sm:grid-cols-[repeat(24,minmax(0,1fr))] sm:gap-0.5">
              {hours.map((item) => {
                const isSelected = selected?.hour === item.hour;
                return (
                  <button
                    key={item.hour}
                    type="button"
                    aria-label={`${item.hour}:00 北京时间，${distributionLabel(item, metric)} ${metric.toUpperCase()}`}
                    aria-pressed={isSelected}
                    onMouseEnter={() => setActive(item.hour)}
                    onFocus={() => setActive(item.hour)}
                    onClick={() => setActive(item.hour)}
                    className={`rounded-md py-1.5 text-center font-mono text-[10px] tabular-nums transition outline-none focus-visible:ring-2 focus-visible:ring-ink/40 ${
                      isSelected
                        ? 'bg-ink font-semibold text-panel'
                        : 'text-ink-tertiary hover:bg-raised hover:text-ink'
                    }`}
                  >
                    {String(item.hour).padStart(2, '0')}
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-12 gap-x-1 gap-y-3 rounded-xl border border-edge/10 bg-panel px-2.5 pb-2.5 pt-4 sm:grid-cols-[repeat(24,minmax(0,1fr))]">
            {hours.map((item) => {
              const value = distributionValue(item, metric);
              const isSelected = selected?.hour === item.hour;
              return (
                <button
                  key={item.hour}
                  type="button"
                  aria-label={`${item.hour}:00 北京时间，${distributionLabel(item, metric)} ${metric.toUpperCase()}`}
                  aria-pressed={isSelected}
                  onMouseEnter={() => setActive(item.hour)}
                  onFocus={() => setActive(item.hour)}
                  onClick={() => setActive(item.hour)}
                  className="group min-h-24 min-w-0 outline-none focus-visible:ring-2 focus-visible:ring-ink/40"
                >
                  <span className="flex h-20 items-end border-b border-edge/15 px-0.5">
                    <span
                      className={`block w-full rounded-t-sm transition ${isSelected ? 'bg-ink' : 'bg-ink/30 group-hover:bg-ink/60'}`}
                      style={{ height: value == null ? 0 : `${Math.max(value ? 6 : 2, (value / max) * 100)}%` }}
                    />
                  </span>
                  <span className={`mt-2 block font-mono text-[10px] tabular-nums ${isSelected ? 'font-semibold text-ink' : 'text-ink-tertiary'}`}>
                    {String(item.hour).padStart(2, '0')}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {metric === 'uv' && <p className="mt-2 text-xs leading-5 text-ink-secondary">各时段显示单小时 UV 峰值，≥ 表示覆盖不全。</p>}
      <div className="mt-2.5 grid grid-cols-2 gap-1.5 sm:grid-cols-4" aria-label="全天四时段分布">
        {bands.map((band) => {
          const isTop = topBandValue > 0 && band.value === topBandValue;
          return (
            <div
              key={band.key}
              className={`rounded-lg border px-2.5 py-1.5 transition ${
                isTop
                  ? 'border-edge/20 bg-panel shadow-[var(--card-shadow)]'
                  : 'border-edge/10 bg-panel/60'
              }`}
            >
              <div className="flex items-center justify-between gap-1 text-[10px]">
                <span className={isTop ? 'font-semibold text-ink' : 'text-ink-secondary'}>
                  {band.label}
                </span>
                <span className="font-mono tabular-nums text-ink-tertiary">{band.detail}</span>
              </div>
              <div className="mt-0.5 flex items-baseline justify-between gap-1">
                <span className="font-mono text-xs font-semibold tabular-nums text-ink">
                  {band.labelValue}
                </span>
                <span className="font-mono text-[9px] text-ink-tertiary">{band.range}</span>
              </div>
              <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-ink/10">
                <div
                  className={`h-full rounded-full ${isTop ? 'bg-ink' : 'bg-ink/35'}`}
                  style={{ width: `${band.ratio}%` }}
                />
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
