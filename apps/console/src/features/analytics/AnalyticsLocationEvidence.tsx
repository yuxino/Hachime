import { locale } from '../../i18n/locale';
import { ArrowUpRight } from 'lucide-react';
import { analyticsTimestamp } from './analytics-model';
import type { ClientIpEvidence, GeoEvidence } from './behavior-types';
import { HelpTip } from '../../components/ui/HelpTip';

const geoProviders = { ipinfo: { name: 'IPinfo', url: 'https://ipinfo.io/' }, ipwhois: { name: 'IPWhois', url: 'https://ipwhois.io/' } };
export function AnalyticsGeoSource({ source }: { source: GeoEvidence['geoSource'] }) {
  const provider = source && source !== 'unknown' ? geoProviders[source] : null;
  return provider ? <a className="underline underline-offset-4" href={provider.url} target="_blank" rel="noopener noreferrer">{provider.name}</a> : <>未知</>;
}
function validIp(ip: string | null): ip is string {
  if (!ip || ip.length > 45) return false;
  if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(ip)) return ip.split('.').every(part => String(Number(part)) === part && Number(part) <= 255);
  if (!ip.includes(':') || !/^[a-fA-F0-9:.]+$/.test(ip)) return false;
  try { return new URL(`https://[${ip}]/`).hostname.startsWith('['); } catch { return false; }
}
export function AnalyticsIpWhoisLink({ ip, compact = false, iconOnly = false }: { ip: string | null; compact?: boolean; iconOnly?: boolean }) {
  if (!validIp(ip)) return null;
  const link = <a className={iconOnly ? 'analytics-icon' : 'inline-flex min-h-11 items-center underline underline-offset-4'} href={`https://ipwho.is/${encodeURIComponent(ip)}?lang=${locale()}&fields=ip,success,country_code,region,city,connection`} target="_blank" rel="noopener noreferrer" aria-label="在 ipwho.is 核对这个 IP" title={iconOnly ? '在 ipwho.is 核对这个 IP' : undefined}>
    {iconOnly ? <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" /> : '在 ipwho.is 核对这个 IP'}
  </a>;
  return iconOnly ? link : <p>{link}{!compact && <HelpTip label="IP 核对链接说明">查询记录中的完整 IP，不自动检测当前出口；查询结果可能随时间变化。</HelpTip>}</p>;
}
export function AnalyticsClientIpSource({ ip, clientIpSource, connectionIp }: ClientIpEvidence & { ip: string | null }) {
  if (clientIpSource === 'cdn-node') return <><p className="break-all">CDN 回源节点 IP：<code className="select-all">{connectionIp || ip || '未记录'}</code></p><p>访客 IP 未记录</p></>;
  return <>
    {clientIpSource === 'aliyun-cdn' && <><p>IP 来源：阿里云 CDN · 已验证</p><p className="break-all">CDN 回源节点 IP：<code className="select-all">{connectionIp || '未记录'}</code></p></>}
    {clientIpSource === 'direct' && <p>IP 来源：直连</p>}
    {(!clientIpSource || clientIpSource === 'legacy-unverified') && <p>历史 IP 来源未核验</p>}
  </>;
}
type Geography = GeoEvidence & ClientIpEvidence & { country?: string; region?: string; city?: string; operator?: string };
export function AnalyticsLocationEvidence({ ip, context, occurredAt, historical = true, showIp = true, showHelp = true, detailsOnly = false }: {
  ip: string | null; context?: Geography; occurredAt?: string; historical?: boolean; showIp?: boolean; showHelp?: boolean; detailsOnly?: boolean;
}) {
  const node = context?.clientIpSource === 'cdn-node';
  const verified = Boolean(!node && context?.clientIpSource !== 'legacy-unverified' && ip && context?.geoSource && context.geoSource !== 'unknown' && context.geoQueriedAt);
  const unverifiedSource = !context?.clientIpSource || context.clientIpSource === 'legacy-unverified';
  const provider = verified && context?.geoSource && context.geoSource !== 'unknown' ? geoProviders[context.geoSource] : null;
  return <div className={`flex min-w-0 flex-wrap items-center gap-x-1 text-xs leading-5 text-ink/60 ${detailsOnly ? 'shrink-0' : ''}`} aria-label="IP 来源与查询依据">
    {!detailsOnly && (node ? <span>访客 IP 未记录</span> : ip ? showIp && <span className="break-all" title={historical ? '访问时记录的 IP' : '本次请求的 IP'}>IP：<code className="select-all">{ip}</code></span> : <span>当时 IP 未保存 · 地区未知</span>)}
    {!detailsOnly && !node && ip && unverifiedSource && <span className="text-ink/50">来源未核验</span>}
    <HelpTip label="IP 来源与查询详情">
      {!node && <p>访客 IP：<code className="select-all break-all">{ip || '未记录'}</code></p>}
      <AnalyticsClientIpSource ip={ip} clientIpSource={context?.clientIpSource} connectionIp={context?.connectionIp} />
      {provider ? <><p>查询来源：{provider.name}</p><p>查询时间：{analyticsTimestamp(context!.geoQueriedAt!)}</p></> : !node && <p>查询依据未记录</p>}
      {!node && context?.operator && !['unknown', 'other'].includes(context.operator) && <p>网络：{context.operator}</p>}
      {occurredAt && <p>访问记录时间：{analyticsTimestamp(occurredAt)}</p>}
      {showHelp && <p>按原 IP 查询，不自动检测当前出口。查询时间可能晚于访问时间；IP 地区不能确认实际位置，历史 CDN 节点不能代表访客位置。</p>}
    </HelpTip>
    {!detailsOnly && provider && context?.geoSource === 'ipwhois' && <AnalyticsIpWhoisLink ip={ip} compact iconOnly />}
  </div>;
}
