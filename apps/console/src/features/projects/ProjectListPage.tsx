import { useState, type ReactNode } from 'react';
import { AlertCircle, ArrowUpRight, BarChart3, ChevronLeft, ChevronRight, FlaskConical, FolderKanban, GitBranch, LayoutGrid, List, LockKeyhole, Pin, PowerOff, RefreshCw, Search } from 'lucide-react';
import type { ProjectOverview } from '../../types';
import { getProjectLivePage, getProjectPreview } from '../../utils/project-preview';
import { isProjectOffline, projectNeedsAttention, type ProjectSort, type ProjectStatusFilter } from '../../utils/project-list-state';
import { Sparkline } from '../../components/ui/Sparkline';
import { StatusBadge } from '../../components/ui/StatusBadge';

type Props = {
  projects: readonly ProjectOverview[];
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

function deliveryNote(project: ProjectOverview, offline: boolean): string | null {
  if (offline) {
    return project.accessPolicy === 'offline' ? '已下线 · 暂停对外访问' : '已下线 · 自定义域名已停用';
  }
  const v = project.lastBuildVersion == null ? '' : `v${project.lastBuildVersion} `;
  if (project.lastBuildStatus === 'failed') return `${v}构建失败${project.currentVersion != null ? ` · 线上 v${project.currentVersion} 正常` : ''}`;
  if (project.lastBuildStatus === 'pending') return `${v}正在构建`;
  if (project.lastBuildStatus === 'uploaded') return `${v}待发布`;
  if (project.currentVersion == null) return '等待首次发布';
  return null;
}

export function ProjectListPage(props: Props) {
  const { projects, counts, filter, sort, query, page, totalPages, matchedCount } = props;
  const offlineCount = counts.offline ?? 0;
  const [viewMode, setViewMode] = useState<'list' | 'grid'>('list');
  const recentTotalPv = projects.reduce((sum, item) => sum + (item.recentAnalytics?.pageViews ?? 0), 0);
  const recentTotalErrors = projects.reduce((sum, item) => sum + (item.recentAnalytics?.errorCount ?? 0), 0);
  const hasRecentMetrics = projects.some((item) => item.recentAnalytics != null);

  return <div className="mx-auto w-full max-w-[1440px]" data-workspace-page="project-list">
    <section aria-label="工作区概览" className="mofu-project-summary">
      <button
        type="button"
        onClick={() => props.onFilterChange(filter === 'healthy' ? 'all' : 'healthy')}
        className={filter === 'healthy' ? 'ring-1 ring-ink/25 bg-panel' : ''}
      >
        <span className="flex items-center gap-1.5">
          <span className="h-1.5 w-1.5 rounded-full bg-success" aria-hidden="true" />
          在线运行
        </span>
        <strong>{counts.healthy}</strong>
      </button>
      <button
        type="button"
        onClick={() => props.onFilterChange(filter === 'attention' ? 'all' : 'attention')}
        className={filter === 'attention' ? 'ring-1 ring-ink/25 bg-panel' : ''}
      >
        <span className="flex items-center gap-1.5">
          <span className={`h-1.5 w-1.5 rounded-full ${counts.attention > 0 ? 'bg-warning' : 'bg-ink/20'}`} aria-hidden="true" />
          需关注
        </span>
        <strong className={counts.attention > 0 ? 'text-warning-text' : ''}>{counts.attention}</strong>
      </button>
      <button
        type="button"
        onClick={() => props.onFilterChange(filter === 'offline' ? 'all' : 'offline')}
        className={filter === 'offline' ? 'ring-1 ring-ink/25 bg-panel' : ''}
      >
        <span className="flex items-center gap-1.5">
          <span className="h-1.5 w-1.5 rounded-full bg-ink/30" aria-hidden="true" />
          已下线
        </span>
        <strong className={offlineCount > 0 ? 'text-ink-secondary' : ''}>{offlineCount}</strong>
      </button>
      <button
        type="button"
        onClick={props.onAllAnalytics}
        className="mofu-summary-link group"
      >
        <span className="flex items-center gap-1.5 md:w-full md:justify-between">
          <span>近 7 天访问</span>
          <ArrowUpRight className="hidden h-3.5 w-3.5 text-ink-tertiary transition group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-ink md:inline" aria-hidden="true" />
        </span>
        <span className="flex flex-wrap items-baseline justify-end gap-2 md:justify-start">
          <strong>{hasRecentMetrics ? recentTotalPv.toLocaleString('zh-CN') : '趋势'}</strong>
          {recentTotalErrors > 0 ? (
            <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-md bg-danger/10 px-1.5 py-0.5 font-mono text-[11px] font-medium text-danger-text">
              <AlertCircle className="h-3 w-3" />
              {recentTotalErrors} 错误
            </span>
          ) : null}
          <ArrowUpRight className="h-3.5 w-3.5 text-ink-tertiary md:hidden" aria-hidden="true" />
        </span>
      </button>
    </section>

    <div className="mb-3 flex flex-wrap items-center justify-between gap-2.5">
      <div className="inline-flex flex-wrap gap-0.5 rounded-xl border border-edge/10 bg-canvas/85 p-0.5" role="group" aria-label="筛选项目状态">
        {([
          { key: 'all', label: '全部', count: counts.all },
          { key: 'healthy', label: '在线', count: counts.healthy },
          { key: 'attention', label: '需关注', count: counts.attention },
          { key: 'offline', label: '已下线', count: offlineCount },
        ] as const).map(item => <button type="button" key={item.key} aria-pressed={filter === item.key} onClick={() => props.onFilterChange(item.key)} className={`min-h-8 rounded-lg px-2.5 text-xs font-medium transition ${filter === item.key ? 'bg-panel text-ink shadow-[0_1px_2px_rgb(0_0_0/0.07)] ring-1 ring-edge/10' : 'text-ink-secondary hover:text-ink'}`}>
          {item.label}<span className="ml-1 font-mono text-[11px] tabular-nums opacity-65">{item.count}</span>
        </button>)}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <div className="hidden items-center rounded-lg border border-edge/10 bg-canvas/85 p-0.5 sm:inline-flex" role="group" aria-label="切换项目视图">
          <button type="button" aria-pressed={viewMode === 'list'} aria-label="列表视图" title="列表视图" onClick={() => setViewMode('list')} className={`flex h-7 w-7 items-center justify-center rounded-md transition ${viewMode === 'list' ? 'bg-panel text-ink shadow-[0_1px_2px_rgb(0_0_0/0.07)]' : 'text-ink-tertiary hover:text-ink'}`}><List className="h-3.5 w-3.5" /></button>
          <button type="button" aria-pressed={viewMode === 'grid'} aria-label="网格视图" title="网格视图" onClick={() => setViewMode('grid')} className={`flex h-7 w-7 items-center justify-center rounded-md transition ${viewMode === 'grid' ? 'bg-panel text-ink shadow-[0_1px_2px_rgb(0_0_0/0.07)]' : 'text-ink-tertiary hover:text-ink'}`}><LayoutGrid className="h-3.5 w-3.5" /></button>
        </div>
        <label className="flex min-h-8 items-center gap-1.5 text-xs text-ink-tertiary">排序<select aria-label="项目排序" value={sort} onChange={event => props.onSortChange(event.target.value as ProjectSort)} className="min-h-8 rounded-lg border border-edge/15 bg-panel px-2.5 py-1 text-xs text-ink shadow-[var(--card-shadow)]"><option value="recent">最近构建</option><option value="attention">需关注优先</option><option value="name">项目名称</option></select></label>
      </div>
    </div>
    {props.pendingProjects}
    {props.error ? <div role="alert" className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-danger/25 bg-danger/5 p-3.5 text-sm"><span>{props.error}{projects.length ? '，下方保留上次成功加载的项目。' : ''}</span><button type="button" className="mofu-btn-ghost" onClick={props.onRetry}><RefreshCw className="h-4 w-4" />重试</button></div> : null}
    {!projects.length && !props.hasPendingProjects && !props.error ? <div className="rounded-2xl border border-dashed border-edge/15 bg-canvas/40 py-14 text-center"><FolderKanban className="mx-auto mb-3 h-7 w-7 text-ink/30" /><h2 className="text-base font-semibold">{counts.all ? '没有匹配结果' : '还没有项目'}</h2><p className="mt-1.5 text-xs text-ink-secondary">{counts.all ? '试试其他名称或清除筛选。' : '创建一个项目，开始构建和发布。'}</p><button type="button" className="mofu-btn-ghost mt-4 px-4 py-2" onClick={() => { if (!counts.all) props.onCreate(); else { props.onQueryChange(''); props.onFilterChange('all'); } }}>{counts.all ? '清除筛选' : '创建项目'}</button></div> : null}
    {projects.length && viewMode === 'grid' ? <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3" aria-label="项目列表">
      {projects.map(project => {
        const name = project.displayName || project.project;
        const offline = isProjectOffline(project);
        const livePage = offline && project.accessPolicy === 'offline' ? null : getProjectLivePage(project);
        const recent = project.recentAnalytics;
        const attention = projectNeedsAttention(project);
        const note = deliveryNote(project, offline);
        return <article key={project.project} className={`group flex flex-col justify-between rounded-xl border border-edge/10 bg-panel p-3.5 shadow-[var(--card-shadow)] transition hover:border-edge/25 hover:bg-canvas/45 ${offline ? 'opacity-65 hover:opacity-100' : ''}`}>
          <div>
            <div className="flex items-start justify-between gap-2.5">
              <button type="button" onClick={() => props.onOpen(project.project)} className="flex min-w-0 flex-1 items-start gap-2.5 text-left" aria-label={`打开项目 ${name}`}>
                {props.renderAvatar(project)}
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    <span className="truncate text-[14px] font-semibold text-ink">{name}</span>
                    {offline ? <PowerOff aria-label="已下线" className="h-3 w-3 shrink-0 text-ink-tertiary" /> : project.accessPolicy === 'passcode' ? <LockKeyhole aria-label="口令访问" className="h-3 w-3 shrink-0 text-ink-tertiary" /> : null}
                  </span>
                  <span className="mt-0.5 block truncate text-[11px] text-ink-tertiary">{project.description || project.project}</span>
                </span>
              </button>
              <button type="button" className="mofu-icon-button h-7 w-7" aria-label={`${props.pinned.includes(project.project) ? '取消固定' : '固定'} ${name}`} aria-pressed={props.pinned.includes(project.project)} onClick={() => props.onTogglePin(project.project)}><Pin className={`h-3.5 w-3.5 ${props.pinned.includes(project.project) ? 'fill-current text-ink' : ''}`} /></button>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-1.5">
              {offline ? (
                <span className="inline-flex items-center gap-1 rounded-md border border-edge/15 bg-canvas px-1.5 py-0.5 text-[11px] font-medium text-ink-tertiary">
                  <span className="h-1.5 w-1.5 rounded-full bg-ink/30" aria-hidden="true" />
                  已下线{project.currentVersion != null ? ` · v${project.currentVersion}` : ''}
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 rounded-md border border-edge/15 bg-canvas px-1.5 py-0.5 font-mono text-[11px] font-medium text-ink">
                  <span className={`h-1.5 w-1.5 rounded-full ${project.currentVersion == null ? 'bg-ink/25' : attention ? 'bg-warning' : 'bg-success'}`} aria-hidden="true" />
                  {project.currentVersion == null ? '未上线' : `v${project.currentVersion}`}
                </span>
              )}
              {project.deploySource === 'cli' ? (
                <span className="inline-flex items-center rounded-md border border-edge/15 bg-canvas px-1.5 py-0.5 font-mono text-[10px] font-medium uppercase tracking-wide text-ink-secondary" title="由 mofu CLI 直接发布">
                  CLI
                </span>
              ) : null}
              {!offline && project.rolloutEnabled && project.rolloutCandidateVersion != null ? (
                <button type="button" onClick={() => props.onOpenRollout?.(project.project)} className="inline-flex items-center gap-1 rounded-md bg-ink px-1.5 py-0.5 text-[11px] font-medium text-panel transition hover:bg-ink/85">
                  <FlaskConical className="h-3 w-3" />灰度 v{project.rolloutCandidateVersion}
                </button>
              ) : null}
            </div>
            {note ? <p className={`mt-2 truncate text-[11px] ${attention ? 'text-warning-text' : 'text-ink-tertiary'}`}>{note}</p> : null}
          </div>
          <div className="mt-3 flex items-center justify-between gap-2 border-t border-edge/10 pt-2.5">
            {recent ? (
              <button type="button" onClick={() => props.onAnalytics(project.project)} className="inline-flex items-center gap-1.5 text-[11px] text-ink-tertiary transition hover:text-ink" aria-label={`${name} 近 7 天 ${recent.pageViews} 浏览，查看统计`}>
                <Sparkline values={recent.daily} width={44} height={13} />
                <span className="font-mono tabular-nums">{recent.pageViews.toLocaleString('zh-CN')} PV</span>
                {recent.errorCount > 0 ? <span className="inline-flex items-center gap-0.5 text-danger-text"><AlertCircle className="h-3 w-3" />{recent.errorCount}</span> : null}
              </button>
            ) : livePage ? (
              <a href={livePage.href} target="_blank" rel="noopener" referrerPolicy="strict-origin" className="inline-flex max-w-[180px] items-center gap-1 truncate text-[11px] text-ink-tertiary hover:text-ink"><span className="truncate">{livePage.domain}</span><ArrowUpRight className="h-3 w-3 shrink-0" /></a>
            ) : <span className="text-[11px] text-ink-tertiary">{project.project}</span>}
            <button type="button" onClick={() => props.onOpen(project.project)} className="inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-xs font-medium text-ink-secondary transition hover:bg-raised hover:text-ink">进入 <ChevronRight className="h-3 w-3" /></button>
          </div>
        </article>;
      })}
    </div> : null}
    {projects.length && viewMode === 'list' ? <div className="mofu-project-list" aria-label="项目列表">
      {projects.map(project => {
        const name = project.displayName || project.project;
        const offline = isProjectOffline(project);
        const preview = getProjectPreview(project);
        const livePage = offline && project.accessPolicy === 'offline' ? null : getProjectLivePage(project);
        const repositoryUrl = project.deploySource === 'cli' ? null : props.repositoryUrl(project.project);
        const recent = project.recentAnalytics;
        const attention = projectNeedsAttention(project);
        const note = deliveryNote(project, offline);
        return <article key={project.project} className={`mofu-project-row group ${offline ? 'opacity-65 hover:opacity-100' : ''}`}>
          <button type="button" onClick={() => props.onOpen(project.project)} className="flex min-w-0 items-center gap-2.5 text-left" aria-label={`打开项目 ${name}`}>
            {props.renderAvatar(project)}
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-center gap-1.5">
                <span className="truncate text-[14px] font-semibold text-ink">{name}</span>
                {offline ? <PowerOff aria-label="已下线" className="h-3 w-3 shrink-0 text-ink-tertiary" /> : project.accessPolicy === 'passcode' ? <LockKeyhole aria-label="口令访问" className="h-3 w-3 shrink-0 text-ink-tertiary" /> : null}
              </span>
              <span className="mt-0.5 block truncate text-[11px] text-ink-tertiary">{project.description || project.project}</span>
            </span>
          </button>
          <div className="mofu-project-production min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              {offline ? (
                <span className="inline-flex items-center gap-1 rounded-md border border-edge/15 bg-canvas px-1.5 py-0.5 text-[11px] font-medium text-ink-tertiary">
                  <span className="h-1.5 w-1.5 rounded-full bg-ink/30" aria-hidden="true" />
                  已下线{project.currentVersion != null ? ` · v${project.currentVersion}` : ''}
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 rounded-md border border-edge/15 bg-canvas px-1.5 py-0.5 font-mono text-[11px] font-medium text-ink">
                  <span className={`h-1.5 w-1.5 rounded-full ${project.currentVersion == null ? 'bg-ink/25' : attention ? 'bg-warning' : 'bg-success'}`} aria-hidden="true" />
                  {project.currentVersion == null ? '未上线' : `v${project.currentVersion}`}
                </span>
              )}
              {project.deploySource === 'cli' ? (
                <span className="inline-flex items-center rounded-md border border-edge/15 bg-canvas px-1.5 py-0.5 font-mono text-[10px] font-medium uppercase tracking-wide text-ink-secondary" title="由 mofu CLI 直接发布">
                  CLI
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
                    灰度 v{project.rolloutCandidateVersion}
                  </button>
                ) : (
                  <StatusBadge tone="solid" dot>灰度 v{project.rolloutCandidateVersion}</StatusBadge>
                )
              ) : null}
            </div>
            {livePage ? <a href={livePage.href} target="_blank" rel="noopener" referrerPolicy="strict-origin" aria-label={`打开线上域名：${name}（新标签页）`} title={livePage.href} className="mt-0.5 flex min-h-6 w-fit max-w-full items-center gap-1 text-[11px] text-ink-tertiary transition hover:text-ink"><span className="truncate">{livePage.domain}</span><ArrowUpRight aria-hidden="true" className="h-3 w-3 shrink-0" /></a> : offline ? <span className="mt-0.5 block truncate text-[11px] text-ink-tertiary line-through">{project.liveDomain || project.project}</span> : <span className="mt-0.5 block truncate text-[11px] text-ink-tertiary">{project.currentVersion == null ? '未发布' : project.liveDomain || '暂无域名'}</span>}
          </div>
          <div className="mofu-project-delivery min-w-0">
            {note ? <p className={`text-[11px] leading-4 ${attention ? 'font-medium text-warning-text' : 'text-ink-tertiary'}`}>{note}</p> : null}
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
              {recent ? (
                <button
                  type="button"
                  onClick={() => props.onAnalytics(project.project)}
                  className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-1 py-0.5 text-[11px] text-ink-secondary transition hover:bg-raised hover:text-ink"
                  aria-label={`${name} 近 7 天 ${recent.pageViews} 浏览，查看统计`}
                >
                  <Sparkline values={recent.daily} width={44} height={14} />
                  <span className="whitespace-nowrap font-mono tabular-nums">{recent.pageViews.toLocaleString('zh-CN')} PV</span>
                  {recent.errorCount > 0 ? (
                    <span className="inline-flex items-center gap-0.5 whitespace-nowrap text-danger-text">
                      <AlertCircle className="h-3 w-3" />{recent.errorCount}
                    </span>
                  ) : null}
                </button>
              ) : null}
              {project.lastBuildAt ? <time dateTime={project.lastBuildAt} className="text-[11px] text-ink-tertiary">{new Date(project.lastBuildAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</time> : null}
            </div>
          </div>
          <div className="mofu-project-actions flex items-center justify-end gap-0.5"><button type="button" className="mofu-icon-button" aria-label={`${props.pinned.includes(project.project) ? '取消固定' : '固定'} ${name}`} aria-pressed={props.pinned.includes(project.project)} onClick={() => props.onTogglePin(project.project)}><Pin className={`h-3.5 w-3.5 ${props.pinned.includes(project.project) ? 'fill-current text-ink' : ''}`} /></button>{project.project !== 'mofu' ? <button type="button" onClick={() => props.onAnalytics(project.project)} className="mofu-icon-button" aria-label={`查看 ${name} 的统计`}><BarChart3 className="h-3.5 w-3.5" /></button> : null}{repositoryUrl ? <a href={repositoryUrl} target="_blank" rel="noopener noreferrer" className="mofu-icon-button" aria-label={`打开 ${name} 的 GitHub 仓库`} title={`${name} 的 GitHub 仓库`}><GitBranch aria-hidden="true" className="h-3.5 w-3.5" /></a> : null}<button type="button" onClick={() => props.onOpen(project.project)} className="mofu-icon-button" aria-label={`进入 ${name} 发布工作台`}><ChevronRight className="h-3.5 w-3.5" /></button>{preview ? <a href={preview.href} target="_blank" rel="noopener noreferrer" className="mofu-icon-button" aria-label={`打开 ${name} · v${preview.version}（新标签页）`} title={`打开 ${name} · v${preview.version}（新标签页） · ${new URL(preview.href).host}`}><ArrowUpRight aria-hidden="true" className="h-3.5 w-3.5" /></a> : null}</div>
        </article>;
      })}
    </div> : null}
    {totalPages > 1 ? <nav aria-label="项目分页" className="mt-3 flex flex-wrap items-center justify-between gap-3 pt-1"><p className="text-xs text-ink-tertiary">共 {matchedCount} 个匹配项目 · 第 {page} / {totalPages} 页</p><div className="flex gap-2"><button type="button" className="mofu-btn-ghost min-h-8 px-2.5 text-xs" onClick={() => props.onPageChange(page - 1)} disabled={page <= 1}><ChevronLeft className="h-3.5 w-3.5" />上一页</button><button type="button" className="mofu-btn-ghost min-h-8 px-2.5 text-xs" onClick={() => props.onPageChange(page + 1)} disabled={page >= totalPages}>下一页<ChevronRight className="h-3.5 w-3.5" /></button></div></nav> : null}
    {query ? <p className="sr-only" role="status"><Search aria-hidden="true" />搜索“{query}”，共 {matchedCount} 个项目</p> : null}
  </div>;
}
