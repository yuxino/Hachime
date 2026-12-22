import { Monitor, Moon, Sun } from 'lucide-react';
import { useThemePreference, type ThemePreference } from '../../utils/theme';

const LABELS: Record<ThemePreference, string> = {
  system: '跟随系统',
  light: '浅色模式',
  dark: '暗黑模式',
};

export function ThemeToggle({
  variant = 'segmented',
  className = '',
}: {
  variant?: 'segmented' | 'icon';
  className?: string;
}) {
  const { preference, resolved, setTheme, cycleTheme } = useThemePreference();

  if (variant === 'icon') {
    const Icon = preference === 'system' ? Monitor : resolved === 'dark' ? Moon : Sun;
    return (
      <button
        type="button"
        onClick={cycleTheme}
        aria-label={`切换主题（当前：${LABELS[preference]}）`}
        title={`主题：${LABELS[preference]}（点击切换）`}
        className={`mofu-icon-button ${className}`}
      >
        <Icon className="h-4 w-4" aria-hidden="true" />
      </button>
    );
  }

  const options: { value: ThemePreference; label: string; icon: typeof Sun }[] = [
    { value: 'light', label: '浅色', icon: Sun },
    { value: 'dark', label: '暗黑', icon: Moon },
    { value: 'system', label: '系统', icon: Monitor },
  ];

  return (
    <div
      role="group"
      aria-label="界面主题"
      className={`inline-grid grid-cols-3 rounded-lg border border-edge/10 bg-raised/80 p-0.5 ${className}`}
    >
      {options.map(({ value, label, icon: Icon }) => {
        const active = preference === value;
        return (
          <button
            key={value}
            type="button"
            aria-pressed={active}
            title={LABELS[value]}
            onClick={() => setTheme(value)}
            className={`inline-flex h-7 items-center justify-center gap-1 rounded-md px-2 text-[11px] font-medium transition ${
              active
                ? 'bg-panel text-ink shadow-[0_1px_2px_rgb(0_0_0/0.08)]'
                : 'text-ink-tertiary hover:text-ink'
            }`}
          >
            <Icon className="h-3 w-3 shrink-0" aria-hidden="true" />
            <span>{label}</span>
          </button>
        );
      })}
    </div>
  );
}
