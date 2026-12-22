import { HelpTip } from '../../components/ui/HelpTip';
import { describeLinkSource, describeReferrer, type LinkSourceEvidence } from './analytics-source';

export function AnalyticsSourceEvidence({ source, linkSource }: { source: string; linkSource?: LinkSourceEvidence }) {
  const description = describeReferrer(source);
  const marker = description.evidence === 'utm_source' || description.evidence === 'ref';
  const supplemental = describeLinkSource(linkSource);
  const candidate = linkSource?.sourceEvidence === 'log_candidate';
  const explanation = description.evidence === 'app'
    ? '应用提供的来源标识，不等于具体页面或搜索。'
    : marker
      ? '链接携带来源标记，可能被复制转发，不等于确认本次从该平台点击。'
      : description.evidence === 'referrer'
        ? '浏览器报告的上游网站，URL 路径不保留。'
        : description.category === '站内'
          ? '记录为站内访问，不能据此确认最初进入网站的外部渠道。'
          : description.category === '其他'
            ? '来源已合并为其他，当前记录不能还原具体上游网站。'
            : '没有可用的入口来源记录；可能是直接打开、来源被隐藏或旧采集未保留，不能确认具体渠道。';

  return <HelpTip label={`来源依据：${description.name}`}>
    <p>{explanation}</p>
    {description.evidence === 'app' && <p>应用标识：<code>{source.slice('android-app:'.length)}</code></p>}
    {description.host && <p>{marker ? '标记来源' : '来源网站'}：{description.host}</p>}
    {marker && <p>链接参数：{description.evidence}</p>}
    {supplemental && (candidate || !marker) && <p>{supplemental}{candidate ? '；按日志时间匹配，尚未确证，不计入来源排行。' : '；链接标记与网页引荐分别记录。'}</p>}
  </HelpTip>;
}
