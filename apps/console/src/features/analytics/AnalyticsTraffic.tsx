import { useId } from 'react';
import { Bot, CircleHelp, Monitor } from 'lucide-react';
import type { AnalyticsTraffic as Traffic } from '../../types';
import { number } from './analytics-metrics';
import { uvCoverage, uvValue } from './analytics-uv';
import { HelpTip } from '../../components/ui/HelpTip';

const groups = [
  { key: 'nonBots', label: '未标记机器人', Icon: Monitor, fill: 'rgb(var(--ink))' },
  { key: 'bots', label: '已识别机器人', Icon: Bot, fill: 'rgb(var(--ink) / 0.42)' },
  { key: 'unclassified', label: '无法分类', Icon: CircleHelp, fill: 'rgb(var(--ink) / 0.14)' },
] as const;

export function AnalyticsTraffic({ traffic, projectScoped, id }: { traffic?: Traffic; projectScoped: boolean; id?: string }) {
  const pattern = useId().replace(/:/g, '');
  if (!traffic) return <section id={id} aria-label="流量构成" className="border-t border-edge/15 py-5"><h2 className="text-base font-semibold">流量构成</h2><p className="mt-2 text-xs text-ink/60">当前报表未提供机器人分类；未知不代表机器人为零。</p></section>;
  const total = groups.reduce((sum, { key }) => sum + traffic[key].pageViews, 0);
  const description = groups.map(({ key, label }) => `${label} ${number.format(traffic[key].pageViews)} PV`).join('，');
  let offset = 0;
  return <section id={id} aria-label="流量构成" className="analytics-section border-t border-edge/15 py-5">
    <header className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
      <div className="flex items-center gap-1"><h2 className="text-base font-semibold">流量构成</h2><HelpTip label="流量分类说明">总量包含机器人，按客户端标记分类。未标记机器人不等于确定是真人，可能包含自动化或自己的浏览；无法分类表示容量合并后缺少信息。UV 按唯一 ID 去重，同一 ID 可能进入多组，各组 UV 不能相加。</HelpTip></div>
    </header>
    <div className="analytics-traffic-grid">
      {groups.map(({ key, label, Icon }) => {
        const value = traffic[key];
        return <div key={key} aria-label={label} className="min-w-0">
          <h3 className="flex min-h-11 items-center gap-1.5 text-xs font-medium text-ink/75 sm:min-h-7"><Icon aria-hidden="true" className="h-4 w-4 shrink-0" />{label}{!value.uvComplete && <HelpTip label={`${label}的 UV 覆盖说明`}>{uvCoverage(value.identifiedPageViews, value.pageViews)}；≥ 表示部分覆盖，未记录表示缺少浏览器 ID。</HelpTip>}</h3>
          <p className="mt-2 flex flex-wrap items-baseline gap-x-2 gap-y-1 tabular-nums">
            <strong className="text-[28px] font-medium tracking-tight">{value.uniqueVisitors == null ? '未记录' : uvValue(value.uniqueVisitors, value.uvComplete)}</strong>
            <span className="text-xs text-ink/55">{projectScoped ? 'UV' : '项目 UV 合计'}</span>
          </p>
          <p className="mt-1 text-sm tabular-nums">{number.format(value.pageViews)} <span className="text-xs text-ink/55">PV</span>{total > 0 && <span className="ml-3 text-xs text-ink/50">占浏览量 {(value.pageViews / total * 100).toFixed(1)}%</span>}</p>
        </div>;
      })}
    </div>
    <figure className="mt-5">
      <svg role="img" aria-label={`浏览量构成：${description}`} viewBox="0 0 1000 12" preserveAspectRatio="none" className="h-3 w-full overflow-hidden rounded-full">
        <title>按 PV 展示的流量比例；UV 不可相加</title>
        <defs><pattern id={pattern} width="8" height="8" patternUnits="userSpaceOnUse"><rect width="8" height="8" fill="rgb(var(--ink) / 0.12)" /><path d="M-2 2L2-2M0 8L8 0M6 10L10 6" stroke="rgb(var(--ink) / 0.38)" strokeWidth="1" /></pattern></defs>
        {total ? groups.map(({ key, fill }) => {
          const x = offset, width = traffic[key].pageViews / total * 1000;
          offset += width;
          return <rect key={key} x={x} width={width} height="12" fill={key === 'unclassified' ? `url(#${pattern})` : fill} />;
        }) : <rect width="1000" height="12" fill="rgb(var(--ink) / 0.12)" />}
      </svg>
      <figcaption className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-[11px] text-ink/55">{groups.map(({ key, label, fill }) => <span key={key} className="inline-flex items-center gap-1.5"><svg aria-hidden="true" width="8" height="8"><rect width="8" height="8" fill={key === 'unclassified' ? `url(#${pattern})` : fill} /></svg>{label}</span>)}{!total && <span>当前范围暂无浏览量</span>}</figcaption>
    </figure>
  </section>;
}
