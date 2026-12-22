import type { ReactNode } from 'react';

type SegmentedControlItem<Value extends string> = {
  count?: number;
  disabled?: boolean;
  icon?: ReactNode;
  label: string;
  value: Value;
};

type SegmentedControlProps<Value extends string> = {
  'aria-label': string;
  className?: string;
  items: readonly SegmentedControlItem<Value>[];
  onChange: (value: Value) => void;
  value: Value;
};

export function SegmentedControl<Value extends string>({
  'aria-label': ariaLabel,
  className = '',
  items,
  onChange,
  value,
}: SegmentedControlProps<Value>) {
  return (
    <div
      aria-label={ariaLabel}
      className={`no-scrollbar inline-flex max-w-full items-center gap-0.5 overflow-x-auto rounded-xl border border-edge/10 bg-canvas/85 p-1 ${className}`}
      role="group"
    >
      {items.map((item) => {
        const active = item.value === value;
        return (
          <button
            key={item.value}
            aria-pressed={active}
            className={`inline-flex min-h-9 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-xs font-medium transition sm:px-3 sm:text-[13px] disabled:pointer-events-none disabled:opacity-40 ${
              active
                ? 'bg-panel font-semibold text-ink shadow-[0_1px_2px_rgb(0_0_0/0.07)] ring-1 ring-edge/10'
                : 'text-ink-secondary hover:text-ink'
            }`}
            disabled={item.disabled}
            onClick={() => onChange(item.value)}
            type="button"
          >
            {item.icon ? <span aria-hidden="true" className="shrink-0">{item.icon}</span> : null}
            <span>{item.label}</span>
            {item.count != null ? (
              <span className="font-mono text-[10px] tabular-nums opacity-65">{item.count}</span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
