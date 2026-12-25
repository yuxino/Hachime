import { locale } from '../../i18n/locale';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowUpRight, Globe2, Link2, Smartphone } from 'lucide-react';
import type { AnalyticsDashboardFilters } from '../../types';
import { getAnalyticsAcquisition } from '../../utils/api';
import { dashboardMatchesFilters } from './analytics-model';
import { referrerPage, telemetryScopeNotice } from './telemetry-model';
import { TelemetryNotice } from './TelemetryNotice';
import { StatusBadge } from '../../components/ui/StatusBadge';

const APP_CONTAINER_LABELS: Record<string, string> = {
  wechat: '微信内打开',
  xiaohongshu: '小红书内打开',
  weibo: '微博内打开',
  douyin: '抖音 / 头条内打开',
  qq: 'QQ 内打开',
  feishu: '飞书内打开',
  dingtalk: '钉钉内打开',
  zhihu: '知乎内打开',
  bilibili: 'B 站内打开',
  telegram: 'Telegram 内打开',
  x: 'X (Twitter) 内打开',
  slack: 'Slack 内打开',
  discord: 'Discord 内打开',
};

type SubTab = 'apps' | 'utm' | 'urls';

function views(value?: number) {
  return value == null ? '—' : `${value.toLocaleString(locale())} PV`;
}

export function AnalyticsAcquisitionPanel({
  filters,
  onSelectReferrer,
}: {
  filters: AnalyticsDashboardFilters;
  onSelectReferrer?: (host: string) => void;
}) {
  const [selection, setSelection] = useState<SubTab>();
  const notice = telemetryScopeNotice('acquisition', filters);
  const query = useQuery({
    enabled: !notice,
    queryKey: ['analytics-acquisition', filters],
    queryFn: ({ signal }) => getAnalyticsAcquisition(filters, signal),
    retry: false,
    staleTime: 60_000,
  });

  if (notice) return <p className="analytics-notice" role="status">{notice}</p>;
  if (query.isLoading) {
    return <p className="py-6 text-xs text-ink-tertiary">正在加载渠道归因与打开环境数据…</p>;
  }

  const data = query.data;
  const mismatch = data?.enabled && (data.timezone !== 'UTC' || !dashboardMatchesFilters(data, filters));
  if (query.isError || !data?.enabled || mismatch) {
    return <TelemetryNotice title="渠道归因与打开环境" error={query.error} mismatch={mismatch}
      schema={data?.unavailableReason === 'schema'} retry={() => void query.refetch()} />;
  }
  const sources = data.referrerUrls.flatMap(row => {
    const url = referrerPage(row);
    return url ? [{ ...row, url }] : [];
  });

  const { totals } = data;
  const subTab = selection ?? (data.appContainers.length ? 'apps' : data.utmCampaigns.length ? 'utm' : sources.length ? 'urls' : 'utm');
  const dimensions: [SubTab, string, number][] = [
    ['utm', 'UTM 活动', totals.utmPageViews],
    ['urls', '具体来源页', totals.referrerUrlPageViews],
    ['apps', 'App 打开环境', totals.appContainerPageViews],
  ];
  return (
    <section aria-label="渠道归因与打开环境" className="min-w-0 space-y-3">
      <header>
        <h3 className="text-sm font-semibold text-ink">精细来源与打开环境</h3>
        <p className="mt-1 text-xs leading-5 text-ink-secondary">
          按 UTC 自然日汇总，北京时间每天 08:00 换日。仅含启用渠道采集后的记录。
        </p>
      </header>
      <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs leading-5 text-ink-secondary">
        <span>渠道记录 <strong className="font-medium tabular-nums text-ink">{views(totals.pageViews)}</strong></span>
        <span>未识别 HTTP 来源 <strong className="font-medium tabular-nums text-ink">{views(totals.unknownReferrerPageViews)}</strong></span>
        {totals.overflowPageViews > 0 && <span>容量合并，无法细分 <strong className="font-medium tabular-nums text-ink">{views(totals.overflowPageViews)}</strong></span>}
      </div>
      <div className="grid min-w-0 grid-cols-3 gap-1.5 sm:gap-3" role="group" aria-label="精细来源维度">
        {dimensions.map(([key, label, count]) => (
          <button
            key={key}
            type="button"
            aria-pressed={subTab === key}
            onClick={() => setSelection(key)}
            className="flex min-w-0 flex-col justify-between gap-1 rounded-xl border border-edge/15 bg-panel px-2.5 py-2.5 text-left text-xs text-ink-secondary hover:border-edge/35 focus-visible:ring-2 focus-visible:ring-ink/40 aria-pressed:border-ink/45 aria-pressed:bg-ink/[0.05] aria-pressed:text-ink sm:px-4"
          >
            <span>{label}</span>
            <strong className="max-w-full break-words text-sm font-semibold tabular-nums text-ink sm:text-base">{views(count)}</strong>
          </button>
        ))}
      </div>
      <p className="text-xs leading-5 text-ink-secondary">
        各项可能重叠。缺少 HTTP 来源时，仍可能有推广标记或 App 信息。{' '}
        {subTab === 'apps' ? '应用环境由浏览器特征推断，历史日报可能包含自动访问。' : null}
        {subTab === 'urls' && sources.length > 0 && onSelectReferrer ? '查看访客按来源域名筛选，不限具体路径。' : null}{' '}
        {subTab === 'utm' || subTab === 'urls' ? '明细最多展示浏览量前 50 组。' : null}
      </p>
      {subTab === 'apps' ? (
        data.appContainers.length === 0 ? (
          <p className="rounded-lg border border-edge/10 px-4 py-6 text-xs text-ink-tertiary">
            所选范围内暂无已识别的 App 内置浏览器访问。
          </p>
        ) : (
          <div className="divide-y divide-edge/10 rounded-xl border border-edge/15 bg-panel">
            {data.appContainers.map((item) => (
              <div key={item.container} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs">
                <div className="flex min-w-0 items-center gap-2.5">
                  <Smartphone className="h-4 w-4 shrink-0 text-ink-tertiary" aria-hidden="true" />
                  <div className="min-w-0">
                    <span className="font-medium text-ink">
                      {APP_CONTAINER_LABELS[item.container] || item.container}
                    </span>
                    {item.unknownReferrerPageViews > 0 ? (
                      <span className="ml-2 text-[11px] text-ink-tertiary">
                        其中 {item.unknownReferrerPageViews.toLocaleString(locale())} 次无 HTTP Referrer
                      </span>
                    ) : null}
                  </div>
                </div>
                <div className="flex items-center gap-3 font-mono tabular-nums text-ink-secondary">
                  <span>{item.pageViews.toLocaleString(locale())} PV</span>
                  <span className="text-ink-tertiary">{item.entries.toLocaleString(locale())} 入口</span>
                </div>
              </div>
            ))}
          </div>
        )
      ) : subTab === 'utm' ? (
        data.utmCampaigns.length === 0 ? (
          <p className="rounded-lg border border-edge/10 px-4 py-6 text-xs text-ink-tertiary">
            {totals.utmPageViews > 0
              ? '暂无可分组的活动。仅含 utm_content 的访问计入 UTM 浏览量。'
              : '所选范围内暂无 UTM 活动记录。'}
          </p>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-edge/15 bg-panel">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-edge/15 text-[11px] text-ink-tertiary">
                  <th className="px-2 py-2.5 sm:px-4 font-normal">来源 (source)</th>
                  <th className="px-2 py-2.5 sm:px-4 font-normal">媒介 (medium)</th>
                  <th className="px-2 py-2.5 sm:px-4 font-normal">活动 (campaign)</th>
                  <th className="px-2 py-2.5 sm:px-4 text-right font-normal">PV</th>
                  <th className="px-2 py-2.5 sm:px-4 text-right font-normal">入口</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-edge/10">
                {data.utmCampaigns.map((row) => (
                  <tr key={JSON.stringify([row.source, row.medium, row.campaign])} className="hover:bg-canvas/70">
                    <td className="min-w-20 break-words px-2 py-2.5 font-medium text-ink [overflow-wrap:anywhere] sm:px-4">{row.source}</td>
                    <td className="min-w-20 px-2 py-2.5 text-ink-secondary [overflow-wrap:anywhere] sm:px-4">{row.medium}</td>
                    <td className="min-w-20 px-2 py-2.5 font-mono text-ink-secondary [overflow-wrap:anywhere] sm:px-4">{row.campaign}</td>
                    <td className="px-2 py-2.5 sm:px-4 text-right font-mono tabular-nums">{row.pageViews.toLocaleString(locale())}</td>
                    <td className="px-2 py-2.5 sm:px-4 text-right font-mono tabular-nums text-ink-tertiary">{row.entries.toLocaleString(locale())}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : sources.length === 0 ? (
        <p className="rounded-lg border border-edge/10 px-4 py-6 text-xs text-ink-tertiary">
          {totals.referrerUrlPageViews > 0 ? '没有可安全展示的来源链接。' : '所选范围内暂无外部来源具体页面路径记录。'}
        </p>
      ) : (
        <div className="divide-y divide-edge/10 rounded-xl border border-edge/15 bg-panel">
          {sources.map((row, index) => (
            <div key={`${row.url}:${index}`} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs">
              <div className="flex min-w-0 basis-full items-center gap-2 sm:flex-1">
                <Link2 className="h-3.5 w-3.5 shrink-0 text-ink-tertiary" aria-hidden="true" />
                <a
                  href={row.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="min-w-0 font-mono leading-5 text-ink hover:underline [overflow-wrap:anywhere]"
                  title={row.url}
                >
                  {row.url.replace(/^https?:\/\//, '')}
                </a>
                <ArrowUpRight className="h-3 w-3 shrink-0 text-ink-tertiary" aria-hidden="true" />
              </div>
              <div className="flex shrink-0 items-center gap-3">
                {row.host && onSelectReferrer ? (
                  <button
                    type="button"
                    onClick={() => onSelectReferrer(row.host)}
                    className="inline-flex min-h-11 items-center gap-1 text-xs text-ink-secondary underline underline-offset-4 hover:text-ink sm:min-h-8"
                  >
                    <Globe2 className="h-3 w-3" />查看访客
                  </button>
                ) : null}
                <StatusBadge tone="neutral">{row.pageViews.toLocaleString(locale())} PV</StatusBadge>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
