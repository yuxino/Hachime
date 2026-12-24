import { locale } from '../../i18n/locale';
import { ArrowDown, ChevronDown, ChevronRight, Plus, Search, X } from 'lucide-react';
import { useState } from 'react';
import type { ScriptLibrary, ScriptUsageSummary } from '../../types';
import type { ScriptLibraryFilter } from './ScriptLibraryRail';
import { groupScriptsByCategory, listScriptCategories, normalizeScriptCategory } from './script-category';

export type ScriptLibrarySort = 'updated' | 'name';
export interface ScriptLibraryTableProps {
  scripts: readonly ScriptLibrary[];
  usageSummaries?: readonly ScriptUsageSummary[];
  query?: string;
  filter?: ScriptLibraryFilter;
  category?: string;
  sort?: ScriptLibrarySort;
  loading?: boolean;
  error?: string | null;
  usageLoading?: boolean;
  usageError?: string | null;
  onQueryChange?: (query: string) => void;
  onFilterChange?: (filter: ScriptLibraryFilter) => void;
  onCategoryChange?: (category: string) => void;
  onSortChange?: (sort: ScriptLibrarySort) => void;
  onSelectScript: (script: ScriptLibrary, mode?: 'content' | 'rollout') => void;
  onCreateScript: () => void;
  onRetry?: () => void;
}
const filters = [{ value: 'all', label: '全部' }, { value: 'active', label: '使用中' }, { value: 'inactive', label: '未启用' }, { value: 'overridden', label: '有覆盖' }] as const;
const control = 'mofu-input min-h-11';

export default function ScriptLibraryTable({ scripts, usageSummaries = [], query = '', filter = 'all', category = '', sort = 'updated', loading = false, error = null, usageLoading = false, usageError = null, onQueryChange, onFilterChange, onCategoryChange, onSortChange, onSelectScript, onCreateScript, onRetry }: ScriptLibraryTableProps) {
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const summaries = new Map(usageSummaries.map((usage) => [usage.scriptId, usage]));
  const hasUsage = !usageError && !usageLoading;
  const normalized = query.trim().toLowerCase();
  const visible = scripts.filter((script) => {
    if (category && normalizeScriptCategory(script.category) !== category) return false;
    if (normalized && ![script.name, script.description, script.category, script.defaultInjectPosition].join(' ').toLowerCase().includes(normalized)) return false;
    const usage = hasUsage ? summaries.get(script.id) : undefined;
    if (filter === 'all') return true;
    if (!usage) return true;
    return filter === 'active' ? usage.enabledProjectCount > 0 : filter === 'inactive' ? usage.enabledProjectCount === 0 : usage.overriddenProjectCount > 0;
  }).sort((a, b) => sort === 'name' ? a.name.localeCompare(b.name, locale()) : (Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || a.name.localeCompare(b.name, locale())));
  const groups = groupScriptsByCategory(visible);
  const reset = () => { onQueryChange?.(''); onFilterChange?.('all'); onCategoryChange?.(''); };
  return <section className="flex h-full min-h-0 flex-col bg-panel text-ink" aria-label="共享脚本列表">
    <header className="shrink-0 border-b border-edge/15 px-4 py-5 md:px-6">
      <div className="flex items-start justify-between gap-4">
        <div><h2 className="text-xl font-semibold tracking-tight">共享脚本</h2><p className="mt-1.5 text-sm text-ink/70">统一编辑内容，按项目配置生效范围。</p></div>
        <button type="button" onClick={onCreateScript} className="mofu-btn-primary h-11 shrink-0 px-4"><Plus className="h-4 w-4" />新建脚本</button>
      </div>
      <div className="mt-5 flex flex-wrap gap-2">
        <label className="relative min-w-[180px] flex-1"><span className="sr-only">搜索脚本</span><Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-ink/70" /><input type="search" value={query} onChange={(event) => onQueryChange?.(event.target.value)} placeholder="搜索名称、说明、分类或注入位置" className={`${control} w-full pl-9 pr-9`} />{query ? <button type="button" onClick={() => onQueryChange?.('')} aria-label="清除脚本搜索" className="mofu-icon-button absolute right-0 top-0"><X className="h-4 w-4" /></button> : null}</label>
        <label><span className="sr-only">脚本分类</span><select value={category} onChange={(event) => onCategoryChange?.(event.target.value)} className={`${control} max-w-40`}><option value="">全部分类</option>{listScriptCategories(scripts).map((value) => <option key={value}>{value}</option>)}</select></label>
        <label><span className="sr-only">脚本排序</span><select value={sort} onChange={(event) => onSortChange?.(event.target.value as ScriptLibrarySort)} className={control}><option value="updated">最近更新</option><option value="name">名称 A–Z</option></select></label>
      </div>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3"><div className="flex flex-wrap gap-1" aria-label="脚本状态筛选">{filters.map((item) => <button type="button" key={item.value} aria-pressed={filter === item.value} disabled={item.value !== 'all' && !hasUsage} onClick={() => onFilterChange?.(item.value)} className={`min-h-11 rounded-md px-3 text-xs font-medium transition disabled:opacity-40 md:min-h-9 ${filter === item.value ? 'bg-ink text-panel' : 'text-ink/70 hover:bg-raised'}`}>{item.label}</button>)}</div><p className="text-xs text-ink/70">{visible.length} / {scripts.length} 个脚本 <ArrowDown className="ml-1 inline h-3 w-3" /></p></div>
    </header>
    {usageError ? <div role="alert" className="border-b border-warning/25 px-4 py-3 text-sm text-warning-text md:px-6">使用情况暂不可用，计数显示未知，状态筛选暂不排除脚本。{onRetry ? <button className="ml-3 underline" type="button" onClick={onRetry}>重试</button> : null}</div> : null}
    <div className="min-h-0 flex-1 overflow-auto">
      {loading ? <p role="status" className="px-6 py-16 text-center text-sm text-ink/70">正在加载脚本…</p> : error ? <div role="alert" className="p-6"><p className="font-medium">脚本列表加载失败</p><p className="mt-2 text-sm text-ink/70">{error}</p>{onRetry ? <button type="button" onClick={onRetry} className="mofu-btn-ghost mt-4 px-4 py-2">重新加载</button> : null}</div> : visible.length === 0 ? <div className="px-6 py-16 text-center"><p className="font-medium">{scripts.length ? '没有匹配的脚本' : '还没有共享脚本'}</p><p className="mt-2 text-sm text-ink/70">{scripts.length ? '调整分类、状态或搜索条件后再试。' : '创建后默认关闭，再配置项目生效范围。'}</p>{scripts.length ? <button type="button" onClick={reset} className="mofu-btn-ghost mt-4 px-4 py-2">清除筛选</button> : null}</div> : <div className="px-4 pb-6 md:px-6">
        <div className="hidden grid-cols-[minmax(0,2fr)_90px_90px_120px_130px] gap-4 border-b border-edge/15 py-3 text-xs text-ink/70 lg:grid"><span>名称 / 用途</span><span>启用项目</span><span>项目覆盖</span><span>项目参数</span><span>最近更新</span></div>
        {groups.map((group) => <section key={group.category} aria-label={`${group.category}分类`}><button type="button" aria-label={`${group.category}，${group.scripts.length} 个脚本`} aria-expanded={!collapsed.includes(group.category)} onClick={() => setCollapsed((current) => current.includes(group.category) ? current.filter((value) => value !== group.category) : [...current, group.category])} className="flex min-h-11 w-full items-center gap-2 border-b border-edge/15 text-left text-xs font-semibold text-ink/70">{collapsed.includes(group.category) ? <ChevronRight className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}{group.category}<span className="font-normal text-ink/70">{group.scripts.length}</span></button>
          {!collapsed.includes(group.category) ? group.scripts.map((script) => {
            const usage = hasUsage ? summaries.get(script.id) : undefined;
            return <article key={script.id} className="grid gap-x-4 gap-y-3 border-b border-edge/10 py-4 sm:grid-cols-4 lg:grid-cols-[minmax(0,2fr)_90px_90px_120px_130px] lg:items-center">
              <button type="button" onClick={() => onSelectScript(script, 'content')} aria-label={`编辑脚本 ${script.name}`} className="col-span-full min-w-0 text-left lg:col-span-1"><span className="block truncate text-sm font-semibold hover:underline">{script.name}</span><span className="mt-1 block truncate text-xs text-ink/70">{script.description || '暂无用途说明'}</span></button>
              <button type="button" onClick={() => onSelectScript(script, 'rollout')} aria-label={`查看 ${script.name} 的生效范围`} className="text-left text-sm"><span className="mr-2 text-xs text-ink/70 lg:hidden">启用项目</span>{usage?.enabledProjectCount ?? '未知'}</button>
              <span className="text-sm text-ink/70"><span className="mr-2 text-xs text-ink/70 lg:hidden">项目覆盖</span>{usage?.overriddenProjectCount ?? '未知'}</span>
              <button type="button" onClick={() => onSelectScript(script, 'rollout')} className="text-left text-xs text-ink/70 underline decoration-ink/20 underline-offset-4">{script.scriptVariables?.length ? `${script.scriptVariables.length} 项 · 查看配置` : '无需参数'}</button>
              <time dateTime={script.updatedAt} className="text-xs text-ink/70">{Number.isNaN(Date.parse(script.updatedAt)) ? '更新时间未知' : new Date(script.updatedAt).toLocaleDateString(locale())}</time>
            </article>;
          }) : null}</section>)}
      </div>}
    </div>
  </section>;
}
