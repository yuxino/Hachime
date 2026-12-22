import { ArrowRight, Fingerprint, Globe2, Pause, Play, RefreshCw, Server } from 'lucide-react';
import { useAnalyticsBrowser } from './AnalyticsBrowserContext';
import { analyticsTimestamp } from './analytics-model';
import { AnalyticsClientIpSource, AnalyticsGeoSource, AnalyticsIpWhoisLink } from './AnalyticsLocationEvidence';
import { visitLocation } from './behavior-model';
import { HelpTip } from '../../components/ui/HelpTip';

export function AnalyticsConfidence({ onOpenRecords, recordsOpen = false }: {
  onOpenRecords?: (source: HTMLButtonElement) => void; recordsOpen?: boolean;
}) {
  const browser = useAnalyticsBrowser();
  const { identity, data, domain, paused, error, denied } = browser;
  const geo = data?.geolocation;
  const verified = Boolean(data?.clientIpSource !== 'cdn-node' && data?.clientIpSource !== 'legacy-unverified' && geo?.configured && geo.available && geo.provider && geo.queriedAt);
  const area = data && verified ? visitLocation(data.network).label : '未知';
  return <section aria-label="本浏览器核对" className="mb-4 border-y border-edge/15 py-4 text-xs leading-6">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="flex min-w-0 items-start gap-2.5">
        <Fingerprint className="mt-1 h-5 w-5 shrink-0 text-ink/65" aria-hidden="true" />
        <div><div className="flex flex-wrap items-center gap-1"><h2 className="text-sm font-medium text-ink/90">本浏览器{data && <span className="ml-2 text-xs font-normal text-ink/60">{paused ? '采集已暂停' : '未手动暂停采集'}</span>}</h2><HelpTip label="本浏览器与采集说明">完整 ID 一致的记录才标记为本浏览器，不通过 IP 认人。{domain ? `采集开关适用于 ${domain} 下已接入统计的站点。` : '此地址不支持共享采集设置。'}隐私设置仍优先；无法区分同一浏览器中的手动操作与自动化验证。</HelpTip></div>
          {(!identity || browser.isPending || denied) && <p className="text-ink/55">{browser.isPending ? '正在核对浏览器标识…' : denied ? '管理会话已失效，请重新解锁。' : data ? '没有可匹配的共享 ID。' : '暂时无法核对本浏览器。'}</p>}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        {identity && onOpenRecords && <button className="analytics-control min-h-11" onClick={event => onOpenRecords(event.currentTarget)}>{recordsOpen ? '返回统计' : '查看本浏览器记录'}</button>}
        {browser.canControl && <button className="analytics-text-action min-h-11" onClick={browser.togglePause}>{paused ? <Play className="h-3.5 w-3.5" aria-hidden="true" /> : <Pause className="h-3.5 w-3.5" aria-hidden="true" />}{paused ? '恢复本浏览器采集' : '暂停本浏览器采集'}</button>}
      </div>
    </div>
    {error && <p role="alert" className="mt-1 text-ink/65">{denied ? '重新解锁后可继续核对。' : data ? '网络核对更新失败，下方保留上次结果。' : '核对请求失败，请重试。'}<button className="analytics-text-action min-h-11 ml-2" disabled={browser.isFetching} onClick={browser.refresh}>重试核对</button></p>}
    {data && <div className="mt-3">
      <p className="text-ink/50">本浏览器的共享 ID</p>
      <code className="block select-all break-all text-ink/80">{identity || '未记录'}</code>
      <div aria-label="本次网络路径" className="mt-3 flex flex-wrap items-start gap-x-4 gap-y-2 border-t border-edge/10 pt-3">
        <div className="min-w-0 flex-1 basis-48"><p className="flex items-center gap-1.5 text-ink/50"><Globe2 className="h-3.5 w-3.5" aria-hidden="true" />{data.clientIpSource === 'cdn-node' ? '访客 IP 未记录' : '访客出口 IP'}</p>{data.clientIpSource !== 'cdn-node' && <code className="block select-all break-all text-ink/85">{data.clientIp || 'IP 未知'}</code>}</div>
        {data.clientIpSource === 'aliyun-cdn' && <><ArrowRight className="mt-4 h-4 w-4 shrink-0 text-ink/40" aria-hidden="true" /><div className="min-w-0 flex-1 basis-48"><p className="flex items-center gap-1.5 text-ink/50"><Server className="h-3.5 w-3.5" aria-hidden="true" />CDN 回源节点 IP</p><code className="block select-all break-all text-ink/85">{data.connectionIp || '未记录'}</code></div></>}
        <div className="min-w-0 flex-1 basis-48"><div className="flex items-center gap-1"><p className="text-ink/50">{area === '未知' ? 'IP 推测地区：未知' : `${error ? '上次' : '本次'} IP 推测地区：${area}`}</p><HelpTip label="IP 定位说明">按本次请求的出口 IP 查询在线 API，可能使用缓存。没有获取设备定位，代理、IPv4 / IPv6 或分流规则可能让不同网站看到不同出口，不能据此确认实际位置。</HelpTip></div><p>{!verified || data.network.operator === 'unknown' ? '网络组织未知' : data.network.operator}</p></div>
      </div>
      {data.clientIpSource === 'aliyun-cdn' ? <p className="text-ink/55">IP 来源：阿里云 CDN · 已验证</p> : <AnalyticsClientIpSource ip={data.clientIp} clientIpSource={data.clientIpSource} connectionIp={data.connectionIp} />}
      <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1 text-ink/60">
        <p>查询来源：{verified ? <AnalyticsGeoSource source={geo!.provider!} /> : '未知'}{geo && !geo.configured ? '（未配置）' : geo && !geo.available ? '（查询不可用）' : ''}</p>
        <p>查询时间：{verified ? analyticsTimestamp(geo!.queriedAt!) : '未知'}{verified && geo?.cacheHit ? '（缓存）' : ''}</p>
        <button className="analytics-text-action min-h-11" disabled={browser.isFetching} onClick={browser.refresh}><RefreshCw className={`h-3.5 w-3.5 ${browser.isFetching ? 'animate-spin' : ''}`} aria-hidden="true" />{browser.isFetching ? '正在重新核对…' : '重新核对网络'}</button>
      </div>
      {verified && geo?.provider === 'ipwhois' && <AnalyticsIpWhoisLink ip={data.clientIp} compact />}
      {error && <p className="mt-1 text-ink/55"><span>上次成功核对</span>：{browser.checkedAt ? analyticsTimestamp(new Date(browser.checkedAt).toISOString()) : '未知'}</p>}
    </div>}
    {browser.message && !denied && <p role="status" className="mt-2 text-ink/65">{browser.message}</p>}
  </section>;
}
