import { LanguageToggle } from '../../i18n/LanguageToggle';
import { isPreviewId, overviewRelease, releaseLabel } from '../../utils/release-identity';
import { useLocale } from '../../i18n/locale';
import { useEffect, useRef, useState } from 'react';
import { Activity, ArrowUpRight, BarChart3, Code2, Command, FolderKanban, LockKeyhole, Pin, Search, X } from 'lucide-react';
import { ThemeToggle } from '../ui/ThemeToggle';

export type WorkspaceSection = 'projects' | 'analytics' | 'scripts';
type ProjectLink = {
  project: string;
  displayName?: string | null;
  currentVersion?: number | null;
  currentVersionLabel?: string | null;
  currentPreviewId?: string | null;
  iconUrl?: string | null;
  accessPolicy?: 'public' | 'passcode' | 'offline';
  domainCount?: number;
  enabledDomainCount?: number;
};

function isShortcutOffline(project: ProjectLink) {
  if (project.accessPolicy === 'offline') return true;
  if (project.domainCount != null && project.domainCount > 0 && project.enabledDomainCount === 0) return true;
  return false;
}

function safeIconSrc(value?: string | null) {
  if (!value) return null;
  try {
    if (/^https?:\/\//i.test(value) || (value.startsWith('/') && !value.startsWith('//'))) {
      const url = new URL(value, window.location.origin);
      if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) return url.href;
    }
  } catch {
    return null;
  }
  return null;
}

function SidebarProjectIcon({ iconUrl, label, offline }: { iconUrl?: string | null; label: string; offline: boolean }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const src = safeIconSrc(iconUrl);
  const initial = label.trim().slice(0, 1).toUpperCase() || '?';
  if (src && failedUrl !== src) {
    return (
      <img
        src={src}
        alt=""
        width={18}
        height={18}
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setFailedUrl(src)}
        className={`h-[18px] w-[18px] shrink-0 rounded-[5px] border border-edge/10 bg-panel object-cover ${offline ? 'grayscale opacity-70' : ''}`}
      />
    );
  }
  return (
    <span className={`flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-[5px] border border-edge/10 bg-panel text-[10px] font-semibold uppercase text-ink-tertiary ${offline ? 'opacity-65' : ''}`}>
      {initial}
    </span>
  );
}
type Props = {
  active: WorkspaceSection;
  selectedProject?: string | null;
  projects: readonly ProjectLink[];
  pinnedProjects?: readonly string[];
  recentProjects?: readonly string[];
  scripts?: readonly { id: number; name: string; category?: string | null }[];
  scriptCount?: number;
  activeCiCount?: number;
  domain: string;
  mobileVisible: boolean;
  onNavigate: (path: string, label: string) => void;
  onOpenCiActivity?: (opener: HTMLElement) => void;
  onLock?: () => void;
};
const sections = [
  { id: 'projects', path: '/projects', label: '项目', detail: '发布、版本与项目配置', icon: FolderKanban },
  { id: 'analytics', path: '/analytics', label: '统计', detail: '流量、地区与访问行为', icon: BarChart3 },
  { id: 'scripts', path: '/scripts', label: '脚本', detail: '共享脚本与生效范围', icon: Code2 },
] as const;

export function WorkspaceNavigation({ active, selectedProject, projects, pinnedProjects = [], recentProjects = [], scripts = [], scriptCount, activeCiCount = 0, domain, mobileVisible, onNavigate, onOpenCiActivity, onLock }: Props) {
  useLocale();
  const [isOpen, setIsOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const shortcuts = [...new Set([...pinnedProjects, ...recentProjects, ...projects.map(project => project.project)])].map(id => projects.find(project => project.project === id)).filter((project): project is ProjectLink => project != null).slice(0, 8);
  const settings = [{ key: 'runtime', label: '访问与运行' }, { key: 'gate', label: '门禁外观' }, { key: 'release', label: '发布策略' }, { key: 'domains', label: '域名' }, { key: 'scripts', label: '项目脚本' }, { key: 'info', label: '项目信息' }, { key: 'archive', label: '删除项目' }];
  const projectVersionSearch = search.trim().match(/^([^\s]+)\s+v?([0-9a-f]{24}|\d+)$/i);
  const versionProject = projectVersionSearch ? projects.find(project => project.project === projectVersionSearch[1] || project.displayName === projectVersionSearch[1]) : null;
  const items = [
    ...(versionProject && projectVersionSearch ? [{ key: 'version', path: `/projects/${versionProject.project}/versions/${projectVersionSearch[2].toLowerCase()}`, label: `${versionProject.displayName || versionProject.project} ${isPreviewId(projectVersionSearch[2].toLowerCase()) ? projectVersionSearch[2].slice(0, 10) : 'v' + projectVersionSearch[2]}`, detail: '版本 · 打开指定构建' }] : []),
    ...sections.map((section) => ({ key: section.id, path: section.path, label: section.label, detail: section.detail })),
    ...projects.map((project) => ({ key: `project:${project.project}`, path: `/projects/${project.project}`, label: project.displayName || project.project, detail: `项目 · ${project.project}` })),
    ...scripts.map(script => ({ key: `script:${script.id}`, path: `/scripts/${script.id}`, label: script.name, detail: `脚本 · ${script.category || '未分类'}` })),
    ...(selectedProject ? [
      { key: 'project-rollout', path: `/projects/${selectedProject}/rollout`, label: '条件灰度', detail: `灰度分流 · ${selectedProject}` },
      ...(selectedProject !== 'mofu' ? [{ key: 'project-analytics', path: `/projects/${selectedProject}/analytics`, label: '项目统计', detail: `访问与体验 · ${selectedProject}` }] : []),
      ...settings.map(item => ({ key: `setting:${item.key}`, path: `/projects/${selectedProject}/settings/${item.key}`, label: item.label, detail: `设置 · ${selectedProject}` })),
    ] : []),
  ].filter((item) => item.key === 'version' || `${item.label} ${item.detail}`.toLowerCase().includes(search.trim().toLowerCase())).slice(0, 40);

  function open() {
    openerRef.current = document.activeElement as HTMLElement | null;
    setSearch(''); setSelected(0); setIsOpen(true);
  }
  function close() { setIsOpen(false); openerRef.current?.focus(); }
  function choose(path: string, label: string) { close(); onNavigate(path, `打开${label}`); }

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k'
        && !(event.target instanceof Element && event.target.closest('.monaco-editor'))) {
        if (document.querySelector('[aria-modal="true"], dialog[open]') && !dialogRef.current) return;
        event.preventDefault();
        if (dialogRef.current) { setIsOpen(false); openerRef.current?.focus(); return; }
        openerRef.current = document.activeElement as HTMLElement | null;
        setSearch(''); setSelected(0); setIsOpen(true);
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    inputRef.current?.focus();
    return () => { document.body.style.overflow = previous; };
  }, [isOpen]);

  useEffect(() => {
    if (isOpen) document.getElementById(`workspace-result-${selected}`)?.scrollIntoView?.({ block: 'nearest' });
  }, [isOpen, selected]);

  return <>
    <aside className="mofu-sidebar hidden xl:flex" aria-label="工作区侧栏">
      <button className="mofu-wordmark" type="button" onClick={() => onNavigate('/projects', '返回项目列表')} aria-label="Hachime 首页">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-edge/10 bg-panel p-0.5 shadow-[var(--card-shadow)]">
          <img src={import.meta.env.BASE_URL + 'favicon.svg'} alt="" width={34} height={34} className="h-[34px] w-[34px] object-contain" />
        </span>
        <span className="min-w-0">
          <strong className="flex items-center gap-1.5 text-[18px] font-semibold leading-none tracking-[-0.045em] text-ink">
            <span>hachime<span className="text-ink-tertiary">.</span></span>
            <span className="h-1.5 w-1.5 rounded-full bg-success" aria-hidden="true" />
          </strong>
          <span className="mt-1 block truncate text-[11px] text-ink-tertiary">Release studio</span>
        </span>
      </button>
      <button type="button" className="mofu-quick-search" onClick={open}>
        <Search className="h-3.5 w-3.5 text-ink-tertiary" />
        <span className="flex-1 text-left">快速跳转…</span>
        <kbd className="inline-flex items-center gap-0.5 rounded border border-edge/15 bg-raised px-1.5 py-0.5 font-mono text-[10px] text-ink-tertiary"><Command className="h-2.5 w-2.5" />K</kbd>
      </button>
      <nav aria-label="工作区导航" className="space-y-0.5 px-3">
        {sections.map(({ id, label, path, icon: Icon }) => <button key={id} type="button" aria-current={active === id ? 'page' : undefined} onClick={() => onNavigate(path, `打开${label}`)} className={`mofu-workspace-nav ${active === id ? 'is-active' : ''}`}>
          <Icon className="h-[16px] w-[16px] shrink-0" /><span className="flex-1 text-left">{label}</span>
          {id === 'projects' ? <span className="mofu-nav-count">{projects.length}</span> : id === 'scripts' && scriptCount != null ? <span className="mofu-nav-count">{scriptCount}</span> : null}
        </button>)}
      </nav>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pt-6">
        <p className="px-2.5 pb-1.5 text-[10px] font-semibold uppercase tracking-[0.08em] text-ink-tertiary">固定与最近访问</p>
        <div className="space-y-0.5">
          {shortcuts.map((project) => {
            const label = project.displayName || project.project;
            const offline = isShortcutOffline(project);
            return (
              <button key={project.project} type="button" onClick={() => onNavigate(`/projects/${project.project}`, `打开项目 ${label}`)} aria-label={`快捷打开 ${label}`} className={`mofu-project-shortcut ${selectedProject === project.project ? 'is-active' : ''} ${offline ? 'opacity-65 hover:opacity-100' : ''}`}>
                <SidebarProjectIcon iconUrl={project.iconUrl} label={label} offline={offline} />
                <span className="min-w-0 flex-1 truncate text-left">{label}</span>
                {pinnedProjects.includes(project.project) ? (
                  <Pin className="h-3 w-3 shrink-0 text-ink-tertiary" aria-label="已固定" />
                ) : offline ? (
                  <span className="shrink-0 text-[10px] text-ink-tertiary">已下线</span>
                ) : project.currentVersion != null ? (
                  <span className="max-w-[7rem] shrink-0 truncate font-mono text-[10px] tabular-nums text-ink-tertiary">{releaseLabel(overviewRelease(project, project.currentVersion))}</span>
                ) : null}
              </button>
            );
          })}
        </div>
        {projects.length > 8 ? <button type="button" onClick={open} className="mt-1 px-2.5 py-2 text-xs text-ink-secondary transition hover:text-ink">查看全部 {projects.length} 个项目 <ArrowUpRight className="inline h-3 w-3" aria-hidden="true" /></button> : null}
        {!projects.length ? <p className="px-2.5 py-2 text-xs leading-5 text-ink-secondary">创建项目后，在这里快速切换。</p> : null}
      </div>
      <footer className="mx-3 mt-auto space-y-2.5 border-t border-edge/10 px-1 py-3.5">
        {activeCiCount > 0 && onOpenCiActivity ? (
          <button
            type="button"
            onClick={(event) => onOpenCiActivity(event.currentTarget)}
            className="flex min-h-9 w-full items-center gap-2 rounded-xl border border-warning/30 bg-warning/10 px-3 text-xs font-medium text-warning-text transition hover:bg-warning/15"
          >
            <Activity className="h-3.5 w-3.5 shrink-0 animate-pulse" />
            <span className="flex-1 text-left">正在构建</span>
            <span className="font-mono tabular-nums">{activeCiCount}</span>
          </button>
        ) : null}
        <ThemeToggle variant="segmented" className="w-full" />
        <div className="flex items-center justify-between gap-2 px-1">
          <p className="min-w-0 truncate font-mono text-[11px] text-ink-secondary">{domain || (typeof window !== 'undefined' ? window.location.host : '')}</p>
          <LanguageToggle />
          {onLock ? <button type="button" onClick={onLock} aria-label="锁定工作区" title="锁定工作区" className="mofu-icon-button h-7 w-7"><LockKeyhole className="h-3.5 w-3.5" /></button> : null}
        </div>
      </footer>
    </aside>
    {mobileVisible ? <nav aria-label="主要导航" className="mofu-mobile-nav safe-area-bottom xl:hidden">
      {sections.map(({ id, label, path, icon: Icon }) => <button key={id} type="button" aria-current={active === id ? 'page' : undefined} onClick={() => onNavigate(path, `打开${label}`)}><Icon className="h-[18px] w-[18px]" /><span>{label}</span></button>)}
      <button type="button" onClick={open} aria-label="搜索工作区"><Search className="h-[18px] w-[18px]" /><span>跳转</span></button>
    </nav> : null}
    {isOpen ? <div className="fixed inset-0 z-[80] flex items-start justify-center bg-black/35 px-4 pt-[14vh] backdrop-blur-[2px]" onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}>
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-label="快速跳转" className="w-full max-w-xl overflow-hidden rounded-2xl border border-edge/15 bg-panel shadow-[var(--modal-shadow)]" onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'Escape') { event.preventDefault(); close(); }
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setSelected((value) => Math.max(0, Math.min(items.length - 1, value + (event.key === 'ArrowDown' ? 1 : -1)))); }
        if (event.key === 'Enter' && event.target === inputRef.current && items[selected]) { event.preventDefault(); choose(items[selected].path, items[selected].label); }
        if (event.key === 'Tab') {
          const focusable = [...dialogRef.current!.querySelectorAll<HTMLElement>('button, input')];
          const first = focusable[0], last = focusable.at(-1);
          if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
          else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
        }
      }}>
        <div className="flex items-center gap-3 border-b border-edge/10 px-4"><Search className="h-4 w-4 text-ink-tertiary" /><input ref={inputRef} value={search} onChange={(event) => { setSearch(event.target.value); setSelected(0); }} placeholder="搜索项目或页面…" aria-label="搜索项目或页面" role="combobox" aria-expanded="true" aria-controls="workspace-results" aria-activedescendant={items[selected] ? `workspace-result-${selected}` : undefined} className="h-14 min-w-0 flex-1 bg-transparent text-base sm:text-[15px] text-ink outline-none placeholder:text-ink-tertiary" /><button type="button" onClick={close} aria-label="关闭快速跳转" className="mofu-icon-button"><X className="h-4 w-4" /></button></div>
        <div id="workspace-results" role="listbox" aria-label="跳转结果" className="max-h-[45vh] overflow-y-auto p-2">
          {items.map((item, index) => <button key={item.key} id={`workspace-result-${index}`} role="option" aria-selected={selected === index} type="button" onMouseEnter={() => setSelected(index)} onClick={() => choose(item.path, item.label)} className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition ${selected === index ? 'bg-raised text-ink' : 'text-ink-secondary'}`}><span className="min-w-0 flex-1"><span className="block text-sm font-medium text-ink">{item.label}</span><span className="mt-0.5 block truncate text-xs text-ink-tertiary">{item.detail}</span></span><ArrowUpRight className={`h-4 w-4 transition ${selected === index ? 'text-ink' : 'text-ink-tertiary/60'}`} /></button>)}
          {!items.length ? <p className="px-3 py-10 text-center text-sm text-ink-secondary">没有匹配的项目或页面。</p> : null}
        </div>
        <footer className="flex items-center justify-between gap-2 border-t border-edge/10 bg-canvas/60 px-4 py-2.5 text-xs text-ink-secondary">
          <span className="hidden sm:block">↑ ↓ 选择 <span className="mx-2">·</span> Enter 打开 <span className="mx-2">·</span> Esc 关闭</span>
          <span className="min-w-0 truncate font-mono sm:hidden">{domain || window.location.host}</span>
          <LanguageToggle className="xl:hidden" />
          {onLock && <button type="button" aria-label="锁定当前会话" onClick={() => { close(); onLock(); }} className="mofu-btn-ghost min-h-11 shrink-0 px-3 xl:hidden"><LockKeyhole size={14} />锁定</button>}
        </footer>
      </div>
    </div> : null}
  </>;
}
