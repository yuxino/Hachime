import { overviewRelease, releaseLabel } from '../../utils/release-identity';
import { locale } from '../../i18n/locale';
import { useState, type ReactNode } from 'react';
import { AlertCircle, ArrowUpRight, BarChart3, ChevronLeft, ChevronRight, FileCode2, FlaskConical, FolderKanban, FolderUp, GitBranch, LayoutGrid, List, LockKeyhole, Pin, PowerOff, RefreshCw, Search } from 'lucide-react';
import type { ProjectOverview } from '../../types';
import { getProjectLivePage, getProjectPreview } from '../../utils/project-preview';
import { isProjectOffline, projectNeedsAttention, type ProjectSort, type ProjectStatusFilter } from '../../utils/project-list-state';
import { Sparkline } from '../../components/ui/Sparkline';
import { StatusBadge } from '../../components/ui/StatusBadge';
import { PreviewActions } from './PreviewActions';

type Props = {
  projects: readonly ProjectOverview[];
  allProjects?: readonly ProjectOverview[];
  analyticsEnabled?: boolean;
  counts: { all: number; healthy: number; attention: number; offline?: number };
  query: string;
  filter: ProjectStatusFilter;
  sort: ProjectSort;
  page: number;
  totalPages: number;
  matchedCount: number;
  error: string | null;
  pendingProjects: ReactNode;
  hasPendingProjects: boolean;
  pinned: readonly string[];
  onClearFilters?: () => void;
  onQueryChange: (query: string) => void;
  onFilterChange: (filter: ProjectStatusFilter) => void;
  onSortChange: (sort: ProjectSort) => void;
  onPageChange: (page: number) => void;
  onTogglePin: (project: string) => void;
  onOpen: (project: string) => void;
  onOpenRollout?: (project: string) => void;
  onAnalytics: (project: string) => void;
  onAllAnalytics: () => void;
  onRetry: () => void;
  onCreate: () => void;
  repositoryUrl: (project: string) => string | null;
  renderAvatar: (project: ProjectOverview) => ReactNode;
};

const sourceBadges = {
  cli: { label: 'CLI', title: '由 Hachime CLI 发布' },
  console: { label: '控制台', title: '由控制台发布' },
  gitlab: { label: 'GitLab', title: '由 GitLab CI 发布' },
};

function projectLabel(project: ProjectOverview, version: number) {
  return releaseLabel(overviewRelease(project, version));
}

function deliveryNote(project: ProjectOverview, offline: boolean): string | null {
  if (project.lastBuildStatus === 'deleting') return '待清理';
  if (offline) {
    return project.accessPolicy === 'offline' ? '已下线 · 暂停对外访问' : '已下线 · 自定义域名已停用';
  }
  const v = project.lastBuildVersion == null ? '' : `${projectLabel(project, project.lastBuildVersion)} `;
  if (project.lastBuildStatus === 'failed') return `${v}构建失败${project.currentVersion != null ? ` · 线上仍为 ${projectLabel(project, project.currentVersion)}` : ''}`;
  if (project.lastBuildStatus === 'pending') return `${v}正在构建`;
  if (project.lastBuildStatus === 'uploaded' && !project.lastBuildActivatedAt) {
    const rolling = project.rolloutEnabled && project.rolloutCandidateVersion != null && project.rolloutCandidateVersion === project.lastBuildVersion;
    return rolling ? `${v}尚未全量` : `${v}待发布`;
  }
  if (project.currentVersion == null) return '等待首次发布';
  return null;
}

const viewKey = 'hachime.projects.view';

function preferredView() {
  try { return localStorage.getItem(viewKey) === 'grid' ? 'grid' : 'list'; }
  catch { return 'list'; }
}

export function ProjectListPage(props: Props) {
  const { projects, counts, filter, sort, query, page, totalPages, matchedCount } = props;
  const offlineCount = counts.offline ?? 0;
  const [viewMode, setView] = useState<'list' | 'grid'>(preferredView);
  function setViewMode(next: 'list' | 'grid') {
    setView(next);
    try { localStorage.setItem(viewKey, next); } catch { /* Keep the current in-memory choice. */ }
  }
  function clearFilters() {
    if (props.onClearFilters) return props.onClearFilters();
    props.onQueryChange('');
    props.onFilterChange('all');
  }
  const all = (props.allProjects ?? projects).filter(project => !project.isEnvironment);
  const recentTotalPv = all.reduce((sum, item) => sum + (item.recentAnalytics?.pageViews ?? 0), 0);
  const recentTotalErrors = all.reduce((sum, item) => sum + (item.recentAnalytics?.errorCount ?? 0), 0);
  const missingErrors = all.some(item => item.recentAnalytics && item.recentAnalytics.errorCount == null);
  const hasRecentMetrics = all.some((item) => item.recentAnalytics != null);

  if (!counts.all && !props.hasPendingProjects && !props.error) {
    return <section aria-label="还没有项目" className="mx-auto flex min-h-[54svh] max-w-[620px] flex-col items-center justify-center py-10 text-center">
      <div className="hachime-folder mb-5 flex h-[124px] w-[min(100%,292px)] items-center justify-center" aria-hidden="true">
        <div className="-rotate-3 rounded-2xl border border-edge/15 bg-panel px-5 py-3 text-left font-mono text-xs shadow-[var(--sheet-shadow)]">
          <span className="flex items-center gap-2 font-semibold"><FolderKanban size={16} />dist/</span>
          <span className="ml-2 mt-2 flex items-center gap-2 border-l border-edge/25 pl-3 text-ink-secondary">
            <FileCode2 size={15} />index.html
          </span>
        </div>
      </div>
      <h2 className="text-[22px] font-semibold tracking-tight">发布第一个站点</h2>
      <p className="mt-3 max-w-[385px] text-sm leading-6 text-ink-secondary">
        选择根目录含 index.html 的 dist 或 build 文件夹，再输入初始化时保存的发布密钥。
      </p>
      <button type="button" onClick={props.onCreate} className="mofu-btn-primary mt-6 min-h-11 px-5">
        <FolderUp size={16} aria-hidden="true" />上传构建目录
      </button>
      <p className="mt-4 max-w-[370px] text-xs leading-5 text-ink-secondary">首次发布默认公开。选择目录后，可先核对文件再发布。</p>
    </section>;
  }

  return <div className="mx-auto w-full max-w-[1440px]" data-workspace-page="project-list">
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2" role="group" aria-label="筛选项目状态">
        {([
          { key: 'all', label: '全部', count: counts.all, color: '' },
          { key: 'healthy', label: '在线', count: counts.healthy, color: 'bg-success' },
          { key: 'attention', label: '需关注', count: counts.attention, color: 'bg-warning' },
          { key: 'offline', label: '已下线', count: offlineCount, color: 'bg-ink/35' },
        ] as const).map(item => <button key={item.key} type="button" aria-pressed={filter === item.key}
          onClick={() => props.onFilterChange(item.key)}
          className="flex min-h-11 items-center gap-1.5 border-b-2 border-transparent text-[13px] text-ink-secondary transition hover:text-ink aria-pressed:border-ink aria-pressed:font-semibold aria-pressed:text-ink">
          {item.color && <span aria-hidden="true" className={'h-1.5 w-1.5 rounded-full ' + item.color} />}
          {item.label}<span className="font-mono text-xs font-normal tabular-nums text-ink-tertiary">{item.count}</span>
        </button>)}
      </div>
      {props.analyticsEnabled !== false && hasRecentMetrics && <button type="button" onClick={props.onAllAnalytics} className="flex items-center gap-2 text-xs text-ink-secondary hover:text-ink">
        近 7 天访问 <strong className="tabular-nums">{recentTotalPv.toLocaleString(locale())}</strong>
        {missingErrors ? <span>异常数据不可用</span> : recentTotalErrors > 0 && <span className="text-danger-text" title="近 7 个 UTC 自然日">{recentTotalErrors} 错误</span>}<ArrowUpRight size={14} />
      </button>}
      <div className="flex flex-wrap items-center gap-2">
        <div className="hidden items-center rounded-lg border border-edge/10 bg-canvas/85 p-0.5 sm:inline-flex" role="group" aria-label="切换项目视图">
          <button type="button" aria-pressed={viewMode === 'list'} aria-label="列表视图" title="列表视图" onClick={() => setViewMode('list')} className={`flex h-7 w-7 items-center justify-center rounded-md transition ${viewMode === 'list' ? 'bg-panel text-ink shadow-[0_1px_2px_rgb(0_0_0/0.07)]' : 'text-ink-tertiary hover:text-ink'}`}><List className="h-3.5 w-3.5" /></button>
          <button type="button" aria-pressed={viewMode === 'grid'} aria-label="网格视图" title="网格视图" onClick={() => setViewMode('grid')} className={`flex h-7 w-7 items-center justify-center rounded-md transition ${viewMode === 'grid' ? 'bg-panel text-ink shadow-[0_1px_2px_rgb(0_0_0/0.07)]' : 'text-ink-tertiary hover:text-ink'}`}><LayoutGrid className="h-3.5 w-3.5" /></button>
        </div>
        <label className="flex items-center gap-1.5 text-xs text-ink-secondary">排序<select aria-label="项目排序" value={sort} onChange={event => props.onSortChange(event.target.value as ProjectSort)} className="min-h-11 rounded-lg border border-edge/15 bg-panel px-2.5 py-1 text-sm text-ink shadow-[var(--card-shadow)] sm:min-h-9 sm:text-xs"><option value="recent">最近构建</option><option value="attention">需关注优先</option><option value="name">项目名称</option></select></label>
      </div>
    </div>
    {props.pendingProjects}
    {props.error && <div role="alert" className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-danger/25 bg-danger/5 p-3.5 text-sm">
      <div className="min-w-0 flex-1">
        <p className="font-medium text-danger-text">{projects.length ? '项目列表刷新失败，仍显示上次加载的内容' : '暂时无法加载项目'}</p>
        <p className="mt-1 break-words text-xs leading-5 text-ink-secondary">{props.error}</p>
      </div>
      <button type="button" className="mofu-btn-ghost" onClick={props.onRetry}><RefreshCw className="h-4 w-4" />重试</button>
    </div>}
    {!projects.length && !props.hasPendingProjects && !props.error && <div className="rounded-xl border border-dashed border-edge/15 py-14 text-center">
      <FolderKanban className="mx-auto mb-3 h-7 w-7 text-ink-tertiary" />
      <h2 className="text-base font-semibold">没有匹配结果</h2>
      <p className="mx-auto mt-2 max-w-sm px-5 text-sm text-ink-secondary">
        {query.trim() ? '请检查项目名称、标识或域名，也可以清除筛选查看全部项目。' : '当前状态下没有项目，清除筛选后可查看全部项目。'}
      </p>
      <button type="button" className="mofu-btn-ghost mt-4 px-4" onClick={clearFilters}>清除筛选</button>
    </div>}
    {projects.length ? <div className={viewMode === 'grid' ? 'hachime-project-grid' : 'mofu-project-list'} aria-label="项目列表">
      {viewMode === 'list' && <div aria-hidden="true" className="hachime-project-columns">
        <span>项目</span><span>当前版本与域名</span><span>最近构建</span><span className="text-right">操作</span>
      </div>}
      {projects.map(project => {
        const name = project.displayName || project.project;
        const offline = isProjectOffline(project);
        const preview = offline ? null : getProjectPreview(project);
        const livePage = offline ? null : getProjectLivePage(project, true);
        const liveStyle = 'mt-0.5 flex min-h-6 w-fit max-w-full items-center gap-1 text-xs text-ink-secondary transition hover:text-ink hover:underline';
        const liveLabel = livePage && <><span className="truncate">{livePage.domain}</span><ArrowUpRight aria-hidden="true" className="h-3 w-3 shrink-0" /></>;
        const sourceBadge = project.deploySource && project.deploySource !== 'github' ? sourceBadges[project.deploySource] : null;
        const repositoryUrl = sourceBadge ? null : props.repositoryUrl(project.project);
        const analytics = props.analyticsEnabled !== false && !project.isEnvironment && project.project !== 'mofu';
        const recent = analytics ? project.recentAnalytics : null;
        const pinned = props.pinned.includes(project.project);
        const pinLabel = (pinned ? '取消固定 ' : '固定 ') + name;
        const attention = projectNeedsAttention(project);
        const note = deliveryNote(project, offline);
        return <article key={project.project} className="mofu-project-row group">
          <button type="button" onClick={() => props.onOpen(project.project)} className="flex min-w-0 items-center gap-2.5 text-left" aria-label={`打开项目 ${name}`}>
            {props.renderAvatar(project)}
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-center gap-1.5">
                <span className="truncate text-[14px] font-semibold text-ink">{name}</span>
                {project.isEnvironment && <span className="rounded-md bg-raised px-1.5 py-0.5 text-[11px] text-ink-secondary">私密环境</span>}
                {offline ? <PowerOff aria-label="已下线" className="h-3 w-3 shrink-0 text-ink-tertiary" /> : project.accessPolicy === 'passcode' ? <LockKeyhole aria-label="口令访问" className="h-3 w-3 shrink-0 text-ink-tertiary" /> : null}
              </span>
              <span className="mt-0.5 block truncate text-xs text-ink-secondary">{project.description || (project.displayName && project.displayName !== project.project ? project.project : project.accessPolicy === 'passcode' ? '口令访问' : offline ? '暂停访问' : project.isEnvironment ? '凭预览链接访问' : project.accessPolicy === 'public' ? '无需口令' : '访问策略未知')}</span>
            </span>
          </button>
          <div className="mofu-project-production min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              {offline ? (
                <span className="inline-flex items-center gap-1 rounded-md border border-edge/15 bg-canvas px-1.5 py-0.5 text-[11px] font-medium text-ink-tertiary">
                  <span className="h-1.5 w-1.5 rounded-full bg-ink/30" aria-hidden="true" />
                  已下线{project.currentVersion != null ? ` · ${projectLabel(project, project.currentVersion)}` : ''}
                </span>
              ) : (
                <span className="inline-flex max-w-full items-center gap-1.5 break-all rounded-md border border-edge/15 bg-canvas px-1.5 py-0.5 font-mono text-[11px] font-medium text-ink">
                  <span className={`h-1.5 w-1.5 rounded-full ${project.currentVersion == null ? 'bg-ink/25' : attention ? 'bg-warning' : 'bg-success'}`} aria-hidden="true" />
                  {project.currentVersion == null ? '未上线' : `${projectLabel(project, project.currentVersion)}`}
                </span>
              )}
              {sourceBadge ? (
                <span className="inline-flex items-center rounded-md border border-edge/15 bg-canvas px-1.5 py-0.5 font-mono text-[10px] font-medium tracking-wide text-ink-secondary" title={sourceBadge.title}>
                  {sourceBadge.label}
                </span>
              ) : null}
              {!offline && project.rolloutEnabled && project.rolloutCandidateVersion != null ? (
                props.onOpenRollout ? (
                  <button
                    type="button"
                    onClick={() => props.onOpenRollout?.(project.project)}
                    className="inline-flex items-center gap-1 rounded-md bg-ink px-1.5 py-0.5 text-[11px] font-medium text-panel transition hover:bg-ink/85"
                  >
                    <FlaskConical className="h-3 w-3" />
                    灰度 {projectLabel(project, project.rolloutCandidateVersion)}
                  </button>
                ) : (
                  <StatusBadge tone="solid" dot>灰度 {projectLabel(project, project.rolloutCandidateVersion)}</StatusBadge>
                )
              ) : null}
            </div>
            {livePage ? project.isEnvironment
              ? <PreviewActions project={project.project} version={null} href={livePage.href} className={liveStyle}
                aria-label={`预览环境：${name}（新标签页）`}>{liveLabel}</PreviewActions>
              : <a href={livePage.href} target="_blank" rel="noopener" referrerPolicy="strict-origin" aria-label={`打开线上域名：${name}（新标签页）`} title={livePage.href} className={liveStyle}>{liveLabel}</a>
              : offline ? <span className="mt-0.5 block truncate text-[11px] text-ink-tertiary line-through">{project.liveDomain || project.project}</span> : <span className="mt-0.5 block truncate text-xs text-ink-secondary">{project.currentVersion == null ? '未发布' : project.liveDomain || '暂无域名'}</span>}
          </div>
          <div className="mofu-project-delivery min-w-0">
            {note ? <p className={`text-xs leading-5 ${attention ? 'font-medium text-warning-text' : 'text-ink-tertiary'}`}>{note}</p> : null}
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
              {recent ? (
                <button
                  type="button"
                  onClick={() => props.onAnalytics(project.project)}
                  className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-1 py-0.5 text-[11px] text-ink-secondary transition hover:bg-raised hover:text-ink"
                  title={`近 ${recent.days} 天（北京时间） · ${recent.pageViews} PV · ${recent.uniqueVisitors == null ? 'UV 暂不可用' : recent.uniqueVisitors + ' UV'} · ${recent.errorCount == null ? '异常数据不可用' : recent.errorCount + ' 次异常（UTC）'}`}
                  aria-label={`${name} 近 7 天 ${recent.pageViews} 浏览，查看统计`}
                >
                  <Sparkline values={recent.daily} width={44} height={14} />
                  <span className="whitespace-nowrap font-mono tabular-nums">{recent.pageViews.toLocaleString(locale())} PV</span>
                  {recent.errorCount != null && recent.errorCount > 0 ? (
                    <span className="inline-flex items-center gap-0.5 whitespace-nowrap text-danger-text">
                      <AlertCircle className="h-3 w-3" />{recent.errorCount}
                    </span>
                  ) : null}
                </button>
              ) : null}
              {project.lastBuildAt ? <time dateTime={project.lastBuildAt} className="text-xs tabular-nums text-ink-secondary">{new Date(project.lastBuildAt).toLocaleString(locale(), { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</time> : null}
            </div>
          </div>
          <div className="mofu-project-actions flex flex-wrap items-center justify-end gap-0.5">
            <button type="button" className="mofu-icon-button" aria-label={pinLabel} title={pinLabel}
              aria-pressed={pinned} onClick={() => props.onTogglePin(project.project)}>
              <Pin className={`h-4 w-4 ${pinned ? 'fill-current text-ink' : ''}`} />
            </button>
            {analytics && <button type="button" onClick={() => props.onAnalytics(project.project)}
              className="mofu-icon-button" title="访问统计" aria-label={`查看 ${name} 的统计`}>
              <BarChart3 size={16} />
            </button>}
            {repositoryUrl && <a href={repositoryUrl} target="_blank" rel="noopener noreferrer"
              className="mofu-icon-button" aria-label={`打开 ${name} 的 GitHub 仓库`} title={`${name} 的 GitHub 仓库`}>
              <GitBranch aria-hidden="true" size={16} />
            </a>}
            <button type="button" onClick={() => props.onOpen(project.project)} className="mofu-icon-button"
              title="进入发布工作台" aria-label={`进入 ${name} 发布工作台`}>
              <ChevronRight size={16} />
            </button>
            {preview && <PreviewActions project={project.project} version={preview.version} href={preview.href} rel="noopener noreferrer"
              className="mofu-icon-button" aria-label={`打开 ${name} · ${projectLabel(project, preview.version)}（新标签页）`}
              title={`打开 ${name} · ${projectLabel(project, preview.version)}（新标签页） · ${new URL(preview.href).host}`}>
              <ArrowUpRight aria-hidden="true" size={16} />
            </PreviewActions>}
          </div>
        </article>;
      })}
    </div> : null}
    {totalPages > 1 ? <nav aria-label="项目分页" className="mt-3 flex flex-wrap items-center justify-between gap-3 pt-1"><p className="text-xs text-ink-tertiary">共 {matchedCount} 个匹配项目 · 第 {page} / {totalPages} 页</p><div className="flex gap-2"><button type="button" className="mofu-btn-ghost min-h-8 px-2.5 text-xs" onClick={() => props.onPageChange(page - 1)} disabled={page <= 1}><ChevronLeft className="h-3.5 w-3.5" />上一页</button><button type="button" className="mofu-btn-ghost min-h-8 px-2.5 text-xs" onClick={() => props.onPageChange(page + 1)} disabled={page >= totalPages}>下一页<ChevronRight className="h-3.5 w-3.5" /></button></div></nav> : null}
    {query ? <p className="sr-only" role="status"><Search aria-hidden="true" />搜索“{query}”，共 {matchedCount} 个项目</p> : null}
  </div>;
}
