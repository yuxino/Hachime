import type { ReactNode } from 'react';

export type StatusTone = 'neutral' | 'solid' | 'warning' | 'danger';

const TONE_CLASS: Record<StatusTone, string> = {
  neutral: 'border-edge/20 bg-raised text-ink-secondary',
  solid: 'border-transparent bg-ink text-panel',
  warning: 'border-warning/30 bg-warning/10 text-warning-text',
  danger: 'border-danger/30 bg-danger/10 text-danger-text',
};

const DOT_CLASS: Record<StatusTone, string> = {
  neutral: 'bg-ink/40',
  solid: 'bg-warning',
  warning: 'bg-warning',
  danger: 'bg-danger',
};

export function StatusBadge({
  tone = 'neutral',
  dot = false,
  children,
  className = '',
}: {
  tone?: StatusTone;
  dot?: boolean;
  children: ReactNode;
  className?: string;
}) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] font-medium leading-4 ${TONE_CLASS[tone]} ${className}`}
    >
      {dot ? <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${DOT_CLASS[tone]}`} aria-hidden="true" /> : null}
      {children}
    </span>
  );
}
