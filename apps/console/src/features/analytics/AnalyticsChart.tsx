import { numberFormatter } from '../../i18n/locale';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { AnalyticsBreakdownMetric } from '../../types';
import { metricLabel, metricName } from './analytics-metrics';

export type ChartSeries = {
  id: string;
  name: string;
  values: (number | null)[];
  complete?: boolean;
  previous?: boolean;
};
const strokes = ['rgb(var(--ink))', 'rgb(var(--ink) / 0.62)', 'rgb(var(--ink) / 0.42)', 'rgb(var(--ink) / 0.25)'];
const dashes = ['', '7 4', '2 4', '10 3 2 3'];
const compact = numberFormatter({ notation: 'compact', maximumFractionDigits: 1 });

export function AnalyticsChart({
  dates,
  series,
  metric,
  label = '趋势日期',
  compactLayout = false,
  onSelectDate,
}: {
  dates: string[];
  series: ChartSeries[];
  metric: AnalyticsBreakdownMetric;
  label?: string;
  compactLayout?: boolean;
  onSelectDate?: (date: string) => void;
}) {
  const [active, setActive] = useState<number | null>(null);
  const [kind, setKind] = useState<'line' | 'bar'>('line');
  const dragging = useRef(false);
  const plotRef = useRef<HTMLDivElement>(null);
  const [{ width, height }, setSize] = useState({ width: 1000, height: 232 });
  // Match both SVG axes to CSS pixels so responsive heights cannot stretch dots or labels.
  useLayoutEffect(() => {
    const plot = plotRef.current;
    if (!plot) return;
    const measure = ({ width, height }: Pick<DOMRectReadOnly, 'width' | 'height'>) => {
      if (width <= 0 || height <= 0) return;
      setSize((size) => (size.width === width && size.height === height ? size : { width, height }));
    };
    measure(plot.getBoundingClientRect());
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      measure(entry.contentRect);
    });
    observer.observe(plot);
    return () => observer.disconnect();
  }, []);
  const id = useId();
  const selected = Math.max(0, Math.min(active ?? dates.length - 1, dates.length - 1));
  const left = 48,
    right = width - 24,
    top = 16,
    bottom = Math.max(top, height - 22);
  const peak = Math.max(1, ...series.flatMap((row) => row.values.map((value) => value ?? 0)));
  const roughStep = Math.max(1, peak / 5);
  const magnitude = 10 ** Math.floor(Math.log10(roughStep));
  const tickStep = ([1, 2, 5, 10].find((step) => step * magnitude >= roughStep) ?? 10) * magnitude;
  const maximum = Math.ceil(peak / tickStep) * tickStep;
  const ticks = Array.from({ length: maximum / tickStep + 1 }, (_, index) => index * tickStep);
  const x = (index: number) =>
    kind === 'bar'
      ? left + ((index + 0.5) * (right - left)) / Math.max(1, dates.length)
      : dates.length === 1
        ? (left + right) / 2
        : left + (index * (right - left)) / (dates.length - 1);
  const y = (value: number) => bottom - (value / maximum) * (bottom - top);
  const choose = (index: number) => setActive(Math.max(0, Math.min(dates.length - 1, index)));
  function selectAt(clientX: number, element: HTMLDivElement) {
    const rect = element.getBoundingClientRect();
    if (!dates.length || rect.width <= 0) return;
    const position = (((clientX - rect.left) / rect.width) * width - left) / (right - left);
    choose(kind === 'bar' ? Math.floor(position * dates.length) : Math.round(position * (dates.length - 1)));
  }
  const valueText = dates.length
    ? `${dates[selected]}，${series.map((row) => `${row.name} ${metricLabel(row.values[selected], metric, row.complete)} ${metric.toUpperCase()}`).join('，')}`
    : '暂无数据';
  return (
    <div className={compactLayout ? "analytics-chart-compact min-w-0" : "min-w-0"}>
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex items-center gap-2">
          <button
            type="button"
            aria-label="前一天"
            disabled={selected === 0}
            onClick={() => choose(selected - 1)}
            className="analytics-icon"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <span className="min-w-24 text-center font-mono text-xs tabular-nums">{dates[selected] || '—'}</span>
          <button
            type="button"
            aria-label="后一天"
            disabled={selected >= dates.length - 1}
            onClick={() => choose(selected + 1)}
            className="analytics-icon"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
          {onSelectDate && dates.length > 1 && dates[selected] ? (
            <button
              type="button"
              onClick={() => onSelectDate(dates[selected])}
              className="ml-1 min-h-11 text-xs text-ink/60 underline underline-offset-4"
            >
              只看这一天
            </button>
          ) : null}
        </div>
        <div role="group" aria-label="趋势图样式" className="analytics-segment">
          {(['line', 'bar'] as const).map((value) => (
            <button type="button" key={value} aria-pressed={kind === value} onClick={() => setKind(value)}>
              {value === 'line' ? '折线' : '柱形'}
            </button>
          ))}
        </div>
      </div>
      <div className="mb-4 flex flex-wrap gap-x-7 gap-y-3" aria-live="polite">
        {series.map((row, index) => (
          <div key={row.id} className="min-w-0 max-w-full">
            <p className="flex items-center gap-2 text-xs text-ink/60">
              <svg width="20" height="8" aria-hidden="true">
                <line
                  x1="0"
                  x2="20"
                  y1="4"
                  y2="4"
                  stroke={strokes[index % 4]}
                  strokeWidth="2"
                  strokeDasharray={row.previous ? '5 4' : dashes[index % 4]}
                />
              </svg>
              <span className="break-words [overflow-wrap:anywhere]">{row.name}</span>
            </p>
            <p className="mt-1 text-xl font-semibold tabular-nums">
              {metricLabel(row.values[selected], metric, row.complete)}
              <span className="ml-1.5 text-[10px] font-normal text-ink/50">{metric.toUpperCase()}</span>
            </p>
          </div>
        ))}
      </div>
      <div
        ref={plotRef}
        role="slider"
        aria-label={label}
        aria-describedby={id}
        aria-valuemin={0}
        aria-valuemax={Math.max(0, dates.length - 1)}
        aria-valuenow={selected}
        aria-valuetext={valueText}
        tabIndex={dates.length ? 0 : -1}
        className="relative outline-none focus-visible:ring-2 focus-visible:ring-ink/30"
        style={{ touchAction: 'pan-y' }}
        onKeyDown={(event) => {
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
          event.preventDefault();
          choose(
            event.key === 'Home'
              ? 0
              : event.key === 'End'
                ? dates.length - 1
                : selected + (event.key === 'ArrowLeft' ? -1 : 1),
          );
        }}
        onPointerDown={(event) => {
          dragging.current = true;
          event.currentTarget.setPointerCapture?.(event.pointerId);
          selectAt(event.clientX, event.currentTarget);
        }}
        onPointerMove={(event) => {
          if (event.pointerType !== 'touch' || dragging.current) selectAt(event.clientX, event.currentTarget);
        }}
        onPointerUp={() => {
          dragging.current = false;
        }}
        onPointerCancel={() => {
          dragging.current = false;
        }}
        onLostPointerCapture={() => {
          dragging.current = false;
        }}
      >
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className={compactLayout ? "block h-28 w-full sm:h-32" : "block h-44 w-full sm:h-56"}
          preserveAspectRatio="xMidYMid meet"
          aria-hidden="true"
        >
          <defs>
            <linearGradient id={`chart-area-${id.replace(/:/g, '')}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="rgb(var(--ink))" stopOpacity="0.14" />
              <stop offset="100%" stopColor="rgb(var(--ink))" stopOpacity="0.01" />
            </linearGradient>
          </defs>
          {ticks.map((value) => (
            <g key={value}>
              <line
                x1={left}
                x2={right}
                y1={y(value)}
                y2={y(value)}
                stroke="currentColor"
                className="text-ink/10"
                strokeDasharray={value ? '3 5' : undefined}
              />
              <text x="0" y={y(value) + 4} fontSize="12" fill="currentColor" className="text-ink/50">
                {compact.format(value)}
              </text>
            </g>
          ))}
          {dates.length ? (
            <line
              x1={x(selected)}
              x2={x(selected)}
              y1={top}
              y2={bottom}
              stroke="currentColor"
              className="text-ink/20"
              strokeDasharray="3 4"
            />
          ) : null}
          {series.map((row, seriesIndex) => {
            const color = strokes[seriesIndex % 4];
            const paths: string[] = [];
            const areaPaths: string[] = [];
            let path = '';
            let startX: number | null = null;
            let lastX: number | null = null;
            row.values.forEach((value, index) => {
              if (value == null) {
                if (path) {
                  paths.push(path);
                  if (startX != null && lastX != null) {
                    areaPaths.push(`${path} L${lastX},${bottom} L${startX},${bottom} Z`);
                  }
                }
                path = '';
                startX = null;
                lastX = null;
              } else {
                const px = x(index);
                const py = y(value);
                if (startX == null) startX = px;
                lastX = px;
                path += `${path ? ' L' : 'M'}${px},${py}`;
              }
            });
            if (path) {
              paths.push(path);
              if (startX != null && lastX != null) {
                areaPaths.push(`${path} L${lastX},${bottom} L${startX},${bottom} Z`);
              }
            }
            const groupWidth = Math.min(38, ((right - left) / Math.max(1, dates.length)) * 0.65);
            const barWidth = groupWidth / Math.max(1, series.length);
            return (
              <g key={row.id}>
                {kind === 'line' && seriesIndex === 0 && !row.previous
                  ? areaPaths.map((areaPath, index) => (
                      <path key={`area-${index}`} d={areaPath} fill={`url(#chart-area-${id.replace(/:/g, '')})`} />
                    ))
                  : null}
                {kind === 'line'
                  ? paths.map((path, index) => (
                      <path
                        key={index}
                        d={path}
                        fill="none"
                        stroke={color}
                        strokeWidth={row.previous ? 1.5 : 2.2}
                        strokeDasharray={row.previous ? '5 4' : dashes[seriesIndex % 4]}
                        strokeLinejoin="round"
                        vectorEffect="non-scaling-stroke"
                      />
                    ))
                  : row.values.map((value, index) =>
                      value == null ? null : (
                        <rect
                          key={dates[index]}
                          x={x(index) - groupWidth / 2 + seriesIndex * barWidth}
                          y={value ? y(value) : bottom - 1}
                          width={Math.max(0.5, barWidth - 1)}
                          height={value ? bottom - y(value) : 1}
                          rx={2}
                          fill={color}
                          opacity={index === selected ? 1 : 0.65}
                        />
                      ),
                    )}
                {kind === 'line'
                  ? row.values.map((value, index) =>
                      value != null &&
                      index !== selected &&
                      row.values[index - 1] == null &&
                      row.values[index + 1] == null ? (
                        <circle key={`point-${index}`} cx={x(index)} cy={y(value)} r="2.5" fill={color} />
                      ) : null,
                    )
                  : null}
                {kind === 'line' && row.values[selected] != null ? (
                  <circle cx={x(selected)} cy={y(row.values[selected]!)} r="3.5" fill={color} />
                ) : null}
              </g>
            );
          })}
        </svg>
      </div>
      <div className="relative h-4 font-mono text-[10px] text-ink/50" aria-label="趋势日期刻度">
        {[...new Set([0, Math.floor((dates.length - 1) / 2), dates.length - 1])]
          .filter((index) => dates[index])
          .map((index) => (
            <span
              key={index}
              style={{ left: `${(x(index) / width) * 100}%` }}
              className={`absolute -translate-x-1/2 whitespace-nowrap ${index !== 0 && index !== dates.length - 1 ? 'hidden sm:inline' : ''}`}
            >
              {dates[index].slice(5)}
            </span>
          ))}
      </div>
      <p id={id} className="sr-only">
        {metricName(metric)} · 悬停、拖动或用左右方向键查看。
        {metric === 'uv' ? ' 每天分别去重，日 UV 不能相加作为本期 UV。' : ''}
      </p>
    </div>
  );
}
