import { usePageName } from './AnalyticsPageNames';
import { ExternalLink } from 'lucide-react';
import type { BehaviorStep } from './behavior-types';
import { eventLabel, targetLabel, validPageUrl } from './behavior-model';

export function AnalyticsStep({ step, link = false }: { step: BehaviorStep & { pageUrl?: string }; link?: boolean }) {
  const name = usePageName();
  if (step.type === 'path' && step.pageUrl && validPageUrl(step.pageUrl)) return <span className="block min-w-0">
    <span>{name(step.value)}</span>
    {link ? <a className="mt-1 block break-all text-xs leading-5 text-ink/65 underline underline-offset-4" href={step.pageUrl} target="_blank" rel="noopener noreferrer" aria-label={`打开已记录页面：${step.pageUrl}（新标签页）`}>{step.pageUrl}</a>
      : <span className="mt-1 block break-all text-xs leading-5 text-ink/65">{step.pageUrl}</span>}
  </span>;
  if (step.type === 'path') return <span className="break-words" title={step.value}>{name(step.value)}{name(step.value) !== step.value && <span className="mt-0.5 block break-all text-[11px] font-normal text-ink/45">{step.value}</span>}</span>;
  const unknown = !step.target && ['outbound', 'download'].includes(step.value);
  const redacted = step.target?.includes('/:id');
  return <span className="block min-w-0">
    <span className="block">{eventLabel(step.value)}</span>
    {step.target && (link ? <a className="mt-1 inline-flex max-w-full items-start gap-1 text-xs leading-5 text-ink/65 underline decoration-ink/25 underline-offset-4 hover:text-ink" href={redacted ? new URL(step.target).origin : step.target} target="_blank" rel="noopener noreferrer" aria-label={`${redacted ? '打开目标网站' : '打开已记录目标'}：${targetLabel(step.target)}（新标签页）`}>
      <span className="min-w-0 break-all">{targetLabel(step.target)}</span><ExternalLink className="mt-1 h-3 w-3 shrink-0" aria-hidden="true" />
    </a> : <span className="mt-1 block break-all text-xs font-normal leading-5 text-ink/60">{targetLabel(step.target)}</span>)}
    {unknown && <span className="mt-1 block text-xs font-normal leading-5 text-ink/50">目标未记录</span>}
    {link && redacted && <span className="mt-1 block text-xs leading-5 text-ink/50">部分路径已脱敏，链接打开目标网站首页。</span>}
  </span>;
}
