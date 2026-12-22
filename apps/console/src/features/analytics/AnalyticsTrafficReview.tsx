import { useAnalyticsBrowser } from './AnalyticsBrowserContext';
import { usePageName } from './AnalyticsPageNames';
import { analyticsTimestamp } from './analytics-model';
import { visitorLabel } from './visitor-records';
import { repeatedTraffic } from './traffic-review';
import type { RecentBehaviorVisit } from './behavior-types';

export function AnalyticsTrafficReview({ visits, onVisitor }: {
  visits: readonly RecentBehaviorVisit[];
  onVisitor: (id: string, source: HTMLElement) => void;
}) {
  const patterns = repeatedTraffic(visits);
  const pageName = usePageName();
  const browser = useAnalyticsBrowser();
  if (!patterns.length) return null;
  return <section aria-label="短时重复访问" className="mt-4 border-y border-edge/15 py-3 text-xs leading-6 text-ink/70">
    <h4 className="font-medium text-ink">短时重复访问，建议核查</h4>
    <p>仅检查本次返回的最近访问；未出现提示不代表没有自动化。以下记录仍计入原统计。</p>
    {patterns.map(pattern => {
      const ids = [...new Set(pattern.visits.map(visit => visit.visitorId).filter((id): id is string => Boolean(id)))];
      return <details key={pattern.path} className="mt-2">
        <summary className="min-h-11 cursor-pointer break-words py-2 text-ink">{pageName(pattern.path)}：10 分钟内 {pattern.visits.length} 次访问、{pattern.pageViews} 次浏览</summary>
        <p>{analyticsTimestamp(new Date(pattern.from).toISOString())} 至 {analyticsTimestamp(new Date(pattern.to).toISOString())}</p>
        <p className="break-all">页面：{pattern.path}</p>
        <p>这些完整访问只浏览同一页面，没有操作事件。可能是重复刷新或自动化，不能据此认定机器人；不按 IP 或运营商判断身份。</p>
        <div className="flex flex-wrap gap-x-4">
          {ids.map(id => <button key={id} type="button" className="analytics-text-action min-h-11" title={id} aria-label={`核查浏览器 ${id}`} onClick={event => onVisitor(id, event.currentTarget)}>{browser.identity === id ? '本浏览器' : visitorLabel(id)} · 查看记录</button>)}
        </div>
        {pattern.visits.some(visit => !visit.visitorId) && <p>部分访问未记录浏览器 ID，无法关联。</p>}
        {browser.identity && ids.includes(browser.identity) && browser.canControl && !browser.paused && <button type="button" className="analytics-text-action min-h-11" onClick={browser.togglePause}>暂停本浏览器后续采集</button>}
        {browser.identity && ids.includes(browser.identity) && browser.paused && <p>本浏览器后续采集已暂停，以上历史记录保留。</p>}
      </details>;
    })}
  </section>;
}
