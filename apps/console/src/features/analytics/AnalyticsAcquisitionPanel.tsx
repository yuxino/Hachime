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

export function AnalyticsAcquisitionPanel({
  filters,
  onSelectReferrer,
}: {
  filters: AnalyticsDashboardFilters;
  onSelectReferrer?: (host: string) => void;
}) {
  const [subTab, setSubTab] = useState<SubTab>('apps');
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

  return (
    <section aria-label="渠道归因与打开环境" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-ink">精细来源与打开环境</h3>
          <p className="mt-0.5 text-xs text-ink-tertiary">
            按 UTC 自然日汇总，北京时间每天 08:00 换日。仅含启用渠道采集后的记录。
          </p>
        </div>
        <div className="analytics-segment" role="group" aria-label="精细来源维度">
          <button type="button" aria-pressed={subTab === 'apps'} onClick={() => setSubTab('apps')}>
            App 打开环境 ({data.appContainers.length})
          </button>
          <button type="button" aria-pressed={subTab === 'utm'} onClick={() => setSubTab('utm')}>
            UTM 活动 ({data.utmCampaigns.length})
          </button>
          <button type="button" aria-pressed={subTab === 'urls'} onClick={() => setSubTab('urls')}>
            具体来源页 ({sources.length})
          </button>
        </div>
      </div>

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
                        其中 {item.unknownReferrerPageViews} 次无 HTTP Referrer
                      </span>
                    ) : null}
                  </div>
                </div>
                <div className="flex items-center gap-3 font-mono tabular-nums text-ink-secondary">
                  <span>{item.pageViews.toLocaleString(locale())} PV</span>
                  <span className="text-ink-tertiary">{item.entries} 入口</span>
                </div>
              </div>
            ))}
          </div>
        )
      ) : subTab === 'utm' ? (
        data.utmCampaigns.length === 0 ? (
          <p className="rounded-lg border border-edge/10 px-4 py-6 text-xs text-ink-tertiary">
            所选范围内暂无携带 UTM（source / medium / campaign）或推广标记的访问。
          </p>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-edge/15 bg-panel">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-edge/15 text-[11px] text-ink-tertiary">
                  <th className="px-4 py-2.5 font-normal">来源 (source)</th>
                  <th className="px-4 py-2.5 font-normal">媒介 (medium)</th>
                  <th className="px-4 py-2.5 font-normal">活动 (campaign)</th>
                  <th className="px-4 py-2.5 text-right font-normal">PV</th>
                  <th className="px-4 py-2.5 text-right font-normal">入口</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-edge/10">
                {data.utmCampaigns.map((row) => (
                  <tr key={`${row.source}:${row.medium}:${row.campaign}`} className="hover:bg-canvas/70">
                    <td className="px-4 py-2.5 font-medium text-ink">{row.source}</td>
                    <td className="px-4 py-2.5 text-ink-secondary">{row.medium}</td>
                    <td className="px-4 py-2.5 font-mono text-ink-secondary">{row.campaign}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">{row.pageViews.toLocaleString(locale())}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-ink-tertiary">{row.entries}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : sources.length === 0 ? (
        <p className="rounded-lg border border-edge/10 px-4 py-6 text-xs text-ink-tertiary">
          所选范围内暂无外部来源具体页面路径记录。
        </p>
      ) : (
        <div className="divide-y divide-edge/10 rounded-xl border border-edge/15 bg-panel">
          {sources.map((row, index) => (
            <div key={`${row.url}:${index}`} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs">
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <Link2 className="h-3.5 w-3.5 shrink-0 text-ink-tertiary" aria-hidden="true" />
                <a
                  href={row.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="min-w-0 truncate font-mono text-ink hover:underline"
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
                    className="inline-flex items-center gap-1 text-[11px] text-ink-secondary underline underline-offset-4 hover:text-ink"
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
