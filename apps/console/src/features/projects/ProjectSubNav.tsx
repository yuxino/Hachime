import { BarChart3, FlaskConical, Layers, Settings } from 'lucide-react';

export type ProjectPrimaryTab = 'release' | 'rollout' | 'analytics' | 'settings';

export function ProjectSubNav({
  project,
  active,
  rolloutActive = false,
  rolloutCandidateVersion = null,
  rolloutCandidateLabel,
  onSelect,
}: {
  project: string;
  active: ProjectPrimaryTab;
  rolloutActive?: boolean;
  rolloutCandidateVersion?: number | null;
  rolloutCandidateLabel?: string;
  onSelect: (tab: ProjectPrimaryTab) => void;
}) {
  const showAnalytics = project.toLowerCase() !== 'mofu';
  const tabs: { key: ProjectPrimaryTab; label: string; icon: typeof Layers; badge?: string }[] = [
    { key: 'release', label: '发布', icon: Layers },
    {
      key: 'rollout',
      label: '灰度',
      icon: FlaskConical,
      badge: rolloutActive && rolloutCandidateVersion != null ? rolloutCandidateLabel ?? `v${rolloutCandidateVersion}` : undefined,
    },
    ...(showAnalytics ? [{ key: 'analytics' as const, label: '统计', icon: BarChart3 }] : []),
    { key: 'settings', label: '设置', icon: Settings },
  ];

  return (
    <nav
      aria-label="项目功能导航"
      className="no-scrollbar mt-3 -mb-3.5 flex items-center gap-1 overflow-x-auto border-t border-edge/10 pt-1.5"
    >
      {tabs.map(({ key, label, icon: Icon, badge }) => {
        const current = active === key;
        return (
          <button
            key={key}
            type="button"
            aria-current={current ? 'page' : undefined}
            onClick={() => onSelect(key)}
            className={`relative inline-flex min-h-9 shrink-0 items-center gap-2 rounded-t-lg border-b-2 px-3.5 text-[13px] font-medium transition ${
              current
                ? 'border-ink font-semibold text-ink'
                : 'border-transparent text-ink-secondary hover:bg-ink/[0.03] hover:text-ink'
            }`}
          >
            <Icon className={`h-3.5 w-3.5 ${current ? 'text-ink' : 'text-ink-tertiary'}`} aria-hidden="true" />
            <span>{label}</span>
            {badge ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-ink px-2 py-0.5 font-mono text-[10px] font-medium leading-none text-panel">
                <span className="h-1.5 w-1.5 rounded-full bg-warning" aria-hidden="true" />
                {badge}
              </span>
            ) : null}
          </button>
        );
      })}
    </nav>
  );
}
