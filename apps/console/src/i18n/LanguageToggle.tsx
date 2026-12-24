import { Languages } from 'lucide-react';
import { setLocale, useLocale } from './locale';

export function LanguageToggle({ className = '' }: { className?: string }) {
  const chinese = useLocale() === 'zh-CN';
  const label = chinese ? 'Switch to English' : '切换到简体中文';
  return <button type="button" aria-label={label} title={label} lang={chinese ? 'en' : 'zh-CN'}
    className={`inline-flex min-h-10 shrink-0 items-center justify-center gap-1.5 rounded-lg px-2 text-xs font-medium text-ink-secondary hover:bg-ink/5 hover:text-ink focus-visible:ring-2 focus-visible:ring-ink/40 ${className}`}
    onClick={() => setLocale(chinese ? 'en' : 'zh-CN')}>
    <Languages size={15} aria-hidden="true" />
    {chinese ? 'EN' : '中文'}
  </button>;
}
