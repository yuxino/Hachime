import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { AnalyticsDashboardFilters, AnalyticsAttributionReport } from '../../types';
import { getAnalyticsAttribution } from '../../utils/api';
import { Select } from '../../components/ui/Select';
import { dashboardMatchesFilters } from './analytics-model';
import { number } from './analytics-metrics';
import { describeReferrer } from './analytics-source';
import { TelemetryNotice } from './TelemetryNotice';

function Counts({ counts, total }: { counts: AnalyticsAttributionReport['totals']; total?: number }) {
  return <>{[counts.pageViews, counts.actions, counts.actionVisits].map((value, i) =>
    <td key={i} className="relative py-2.5 pl-1 text-right tabular-nums">
      {number.format(value)}
      {i === 1 && total && value > 0 ? <span aria-hidden="true" className="absolute bottom-1 right-0 h-0.5 rounded-full bg-accent/60"
        style={{ width: (value / total * 90) + '%' }} /> : null}
    </td>)}</>;
}

function eventLabel(value: string) {
  if (value === 'download') return '下载链接点击';
  if (value === 'download:package') return '应用包与 ZIP 点击';
  if (value === 'outbound') return '外链点击';
  return value;
}

function Discovery({ data }: { data: AnalyticsAttributionReport }) {
  // Count only PV from visible referrer hosts. Visits across sources can overlap.
  let search = 0, assistants = 0;
  for (const row of data.sources) {
    const source = describeReferrer(row.referrer);
    if (source.evidence !== 'referrer') continue;
    if (source.category === '搜索') search += row.pageViews;
    if (source.category === 'AI 助手') assistants += row.pageViews;
  }
  return (
    <section aria-label="搜索与 AI 来源" className="my-3 border-y border-edge/10 py-3">
      <dl className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
        <div><dt className="text-ink-secondary">搜索引擎来源</dt><dd className="mt-1 font-mono">{search ? `${number.format(search)} PV` : '暂无数据'}</dd></div>
        <div><dt className="text-ink-secondary">AI 助手来源</dt><dd className="mt-1 font-mono">{assistants ? `${number.format(assistants)} PV` : '暂无数据'}</dd></div>
        <div><dt className="text-ink-secondary">SEO 展现与排名</dt><dd className="mt-1">暂无数据</dd></div>
        <div><dt className="text-ink-secondary">GEO 引用</dt><dd className="mt-1">暂无数据</dd></div>
      </dl>
      <p className="mt-2 text-xs leading-5 text-ink-tertiary">仅统计列表中可识别的来源主机，排除链接标记。来源无法确认搜索词，AI 引流也无法证明内容被引用。</p>
    </section>
  );
}

export function AnalyticsAttribution({ filters }: { filters: AnalyticsDashboardFilters }) {
  const title = '哪些来源带来了操作？';
  const [selection, setSelection] = useState('');
  const query = useQuery({
    queryKey: ['analytics-attribution', filters, selection],
    queryFn: ({ signal }) => getAnalyticsAttribution(filters, selection, signal),
    retry: false, staleTime: 60_000,
  });
  const data = query.data;
  const mismatch = data?.enabled && (data.timezone !== 'Asia/Shanghai' || !dashboardMatchesFilters(data, filters));
  const names = new Set([...(data?.eventNames ?? []), selection]);
  if (names.has('download') || names.has('download:package')) {
    names.add('download');
    names.add('download:package');
  }
  names.delete('');
  const complete = data?.enabled && !query.isError && !mismatch;
  return (
    <section aria-label={title} className="mb-6 min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-ink">{title}</h3>
        <Select className="w-full sm:w-52" aria-label="按操作筛选" value={selection} onValueChange={setSelection}>
          <option value="">全部操作</option>
          {[...names].map(name => <option key={name} value={name}>{eventLabel(name)}</option>)}
        </Select>
      </div>
      {query.isLoading ? <p className="py-6 text-xs text-ink-secondary" role="status">正在读取来源与操作…</p>
        : !complete ? <TelemetryNotice title={title} error={query.error} mismatch={mismatch}
          schema={data?.unavailableReason === 'schema'} retry={() => void query.refetch()} />
        : <>
          <p className="mt-2 text-xs leading-5 text-ink-secondary">北京时间 · 含自动化流量。按行为明细记录操作当时的来源。</p>
          {data.coverage.captureLimited && <p role="status" className="analytics-notice">相关 UTC 日已触发采集上限，明细可能不全。</p>}
          <Discovery data={data} />
          {!data.sources.length ? <p role="status" className="py-5 text-sm text-ink-secondary">所选范围内没有行为明细。</p> : <>
            <table className="mt-3 w-full table-fixed text-right text-xs text-ink sm:text-sm">
              <caption className="sr-only">{title}</caption>
              <thead className="text-ink-secondary">
                <tr className="border-b border-edge/15">
                  <th className="w-[39%] py-2 text-left font-medium" scope="col">来源</th>
                  <th className="font-medium" scope="col">明细 PV</th>
                  <th className="font-medium" scope="col">操作次数</th>
                  <th className="font-medium" scope="col">触发访问</th>
                </tr>
              </thead>
              <tbody>
                <tr className="border-b border-edge/15 bg-accent/5 font-semibold">
                  <th scope="row" className="text-left">全部来源</th>
                  <Counts counts={data.totals} />
                </tr>
                {data.sources.map(row => {
                  const source = describeReferrer(row.referrer);
                  return <tr key={row.referrer} className="border-b border-edge/10">
                    <th scope="row" className="py-2 text-left font-normal [overflow-wrap:anywhere]">
                      {source.evidence === 'app' ? source.name : source.label}
                      {source.host && (source.label !== source.host || source.evidence !== 'referrer') && <span className="block text-xs text-ink-tertiary">{source.evidence === 'referrer' ? '' : source.evidence + ' · '}{source.host}</span>}
                    </th>
                    <Counts counts={row} total={data.totals.actions} />
                  </tr>;
                })}
              </tbody>
            </table>
            <div className="mt-3 space-y-1 text-xs leading-5 text-ink-secondary">
              <p>触发访问按项目和会话去重。同一次访问可有多个来源，各行不能相加。</p>
              {data.coverage.moreSources && <p>仅列操作次数前 20 的来源，合计包含全部来源。</p>}
              {data.packages && <p>按链接后缀识别 DMG、EXE、MSI、PKG、APK、DEB、RPM、AppImage 和 ZIP。点击不代表完成安装。</p>}
              {data.coverage.directViews > 0 && <p>
                {`来源未知的 ${number.format(data.coverage.directViews)} PV 中，${number.format(data.coverage.directTagged)} 次带渠道标记，${number.format(data.coverage.directInApp)} 次识别到应用环境。`}
              </p>}
              {data.evidence && data.evidence.unknownActions > 0 && <p>
                {`来源未知的 ${number.format(data.evidence.unknownActions)} 次操作中，${number.format(data.evidence.taggedActions)} 次带渠道标记，${number.format(data.evidence.inAppActions)} 次识别到应用环境。`}
              </p>}
              {(data.coverage.directViews > 0 || !!data.evidence?.unknownActions) &&
                <p>两类线索可能重叠，无法确认引流网站。</p>}
            </div>
            {data.evidence && data.evidence.channels.length > 0 && <>
              <table className="mt-5 w-full table-fixed text-right text-xs text-ink sm:text-sm">
                <caption className="pb-2 text-left text-sm font-semibold">按渠道标记看操作</caption>
                <thead className="text-ink-secondary">
                  <tr className="border-b border-edge/15">
                    <th className="w-[39%] py-2 text-left font-medium" scope="col">来源标记</th>
                    <th className="font-medium" scope="col">明细 PV</th>
                    <th className="font-medium" scope="col">操作次数</th>
                    <th className="font-medium" scope="col">触发访问</th>
                  </tr>
                </thead>
                <tbody>
                  {data.evidence.channels.map(row =>
                    <tr key={row.source} className="border-b border-edge/10">
                      <th scope="row" className="py-2 text-left font-normal [overflow-wrap:anywhere]"><bdi>{row.source}</bdi></th>
                      <Counts counts={row} total={data.totals.actions} />
                    </tr>)}
                </tbody>
              </table>
              <p className="mt-2 text-xs leading-5 text-ink-secondary">按链接中的 utm_source 和可识别的渠道别名分组。与上方来源表共用同一批记录。</p>
            </>}
            {data.evidence?.moreChannels && <p className="text-xs leading-5 text-ink-secondary">仅列出最多 10 个有效标记，部分标记未展示。</p>}
          </>}
        </>}
    </section>
  );
}
