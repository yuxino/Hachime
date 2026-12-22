import { Loader2, Plus, Search, X } from 'lucide-react';
import { useState } from 'react';
import type { ScriptLibrary, ScriptUsageSummary } from '../../types';
import { groupScriptsByCategory } from './script-category';

export type ScriptLibraryFilter = 'all' | 'active' | 'inactive' | 'overridden';

export interface ScriptLibraryRailProps {
  scripts: readonly ScriptLibrary[];
  usageSummaries?: readonly ScriptUsageSummary[];
  selectedScriptId?: number | null;
  dirtyScriptId?: number | null;
  query?: string;
  filter?: ScriptLibraryFilter;
  loading?: boolean;
  error?: string | null;
  onQueryChange?: (query: string) => void;
  onFilterChange?: (filter: ScriptLibraryFilter) => void;
  onSelectScript: (script: ScriptLibrary) => void;
  onCreateScript: () => void;
  onRetry?: () => void;
}

const FILTERS: readonly { key: ScriptLibraryFilter; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'active', label: '使用中' },
  { key: 'inactive', label: '未启用' },
  { key: 'overridden', label: '有覆盖' },
];

export default function ScriptLibraryRail({
  scripts,
  usageSummaries = [],
  selectedScriptId = null,
  dirtyScriptId = null,
  query,
  filter,
  loading = false,
  error = null,
  onQueryChange,
  onFilterChange,
  onSelectScript,
  onCreateScript,
  onRetry,
}: ScriptLibraryRailProps) {
  const [internalQuery, setInternalQuery] = useState('');
  const [internalFilter, setInternalFilter] = useState<ScriptLibraryFilter>('all');
  const activeQuery = query ?? internalQuery;
  const activeFilter = filter ?? internalFilter;
  const usageByScriptId = new Map(usageSummaries.map((summary) => [summary.scriptId, summary]));
  const normalizedQuery = activeQuery.trim().toLowerCase();
  const visibleScripts = scripts.filter((script) => {
    const usage = usageByScriptId.get(script.id);
    const matchesQuery =
      !normalizedQuery ||
      [script.name, script.description || '', script.category, script.defaultInjectPosition]
        .join(' ')
        .toLowerCase()
        .includes(normalizedQuery);

    if (!matchesQuery) {
      return false;
    }

    if (activeFilter === 'active') {
      return (usage?.enabledProjectCount || 0) > 0;
    }

    if (activeFilter === 'inactive') {
      return (usage?.enabledProjectCount || 0) === 0;
    }

    if (activeFilter === 'overridden') {
      return (usage?.overriddenProjectCount || 0) > 0;
    }

    return true;
  });
  const groupedScripts = groupScriptsByCategory(visibleScripts);

  function updateQuery(nextQuery: string) {
    if (query === undefined) {
      setInternalQuery(nextQuery);
    }
    onQueryChange?.(nextQuery);
  }

  function updateFilter(nextFilter: ScriptLibraryFilter) {
    if (filter === undefined) {
      setInternalFilter(nextFilter);
    }
    onFilterChange?.(nextFilter);
  }

  return (
    <aside className="flex h-full min-h-0 flex-col border-r border-edge/15 bg-raised text-ink" aria-label="脚本目录">
      <div className="border-b border-edge/15 px-4 pb-4 pt-5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-medium text-ink/70">脚本目录</p>
            <p className="mt-1 text-sm text-ink/70">{scripts.length} 个共享脚本</p>
          </div>
          <button
            type="button"
            onClick={onCreateScript}
            className="mofu-btn-primary min-h-11 px-3"
          >
            <Plus className="h-4 w-4" />
            新建
          </button>
        </div>

        <label className="relative mt-4 block">
          <span className="sr-only">搜索脚本</span>
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink/55" />
          <input
            type="search"
            name="script-library-search"
            value={activeQuery}
            onChange={(event) => updateQuery(event.target.value)}
            placeholder="搜索名称或说明"
            className="mofu-input h-11 pl-9 pr-11"
          />
          {activeQuery ? (
            <button
              type="button"
              onClick={() => updateQuery('')}
              aria-label="清除脚本搜索"
              className="mofu-icon-button absolute right-0 top-1/2 -translate-y-1/2"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          ) : null}
        </label>

        <div className="mt-3 flex gap-1 overflow-x-auto pb-0.5" aria-label="筛选脚本">
          {FILTERS.map((item) => (
            <button
              key={item.key}
              type="button"
              aria-pressed={activeFilter === item.key}
              onClick={() => updateFilter(item.key)}
              className={`shrink-0 rounded-md px-3 text-xs font-medium transition min-h-11 md:min-h-9 ${
                activeFilter === item.key
                  ? 'bg-ink text-panel'
                  : 'text-ink/70 hover:bg-ink/[0.06] hover:text-ink'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {loading ? (
          <div className="flex h-32 items-center justify-center text-sm text-ink/70" role="status">
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            加载脚本中
          </div>
        ) : error ? (
          <div className="m-2 rounded-lg border border-edge/15 bg-panel p-4">
            <p className="text-sm font-medium text-ink">目录暂时不可用</p>
            <p className="mt-2 text-sm leading-6 text-ink/70">{error}</p>
            {onRetry ? (
              <button
                type="button"
                onClick={onRetry}
                className="mofu-btn-ghost mt-4 min-h-11 px-3"
              >
                重试
              </button>
            ) : null}
          </div>
        ) : visibleScripts.length === 0 ? (
          <div className="m-2 rounded-lg border border-dashed border-edge/20 bg-panel px-4 py-8 text-center">
            <p className="text-sm font-medium text-ink/70">
              {scripts.length === 0 ? '还没有脚本' : '没有匹配的脚本'}
            </p>
            <p className="mt-2 text-xs leading-5 text-ink/70">
              {scripts.length === 0 ? '新建脚本后默认保持关闭，再选择项目投放。' : '调整筛选或清除搜索后再试。'}
            </p>
          </div>
        ) : (
          <div className="space-y-4 pb-3">
            {groupedScripts.map((group) => (
              <section key={group.category} aria-labelledby={`script-category-${group.category}`}>
                <div className="flex items-center justify-between px-2 pb-1.5 pt-1">
                  <h3
                    id={`script-category-${group.category}`}
                    className="truncate text-xs font-semibold text-ink/70"
                  >
                    {group.category}
                  </h3>
                  <span className="font-mono text-xs tabular-nums text-ink/70">{group.scripts.length}</span>
                </div>
                <ul className="space-y-0.5">
                  {group.scripts.map((script) => {
                    const usage = usageByScriptId.get(script.id);
                    const selected = script.id === selectedScriptId;
                    const dirty = script.id === dirtyScriptId;
                    const enabledCount = usage?.enabledProjectCount || 0;
                    const totalCount = usage?.totalProjectCount || 0;
                    const overrideCount = usage?.overriddenProjectCount || 0;

                    return (
                      <li key={script.id}>
                        <button
                          type="button"
                          onClick={() => onSelectScript(script)}
                          aria-current={selected ? 'page' : undefined}
                          className={`group w-full rounded-lg border px-3 py-3 text-left transition ${
                            selected ? 'border-ink bg-ink text-panel' : 'border-transparent text-ink hover:bg-panel'
                          }`}
                        >
                          <span className="flex items-start justify-between gap-3">
                            <span className="min-w-0 flex-1">
                              <span className="flex items-center gap-2">
                                <span className="truncate text-sm font-semibold">{script.name}</span>
                                {dirty ? (
                                  <span
                                    className={`h-1.5 w-1.5 shrink-0 rounded-full ${selected ? 'bg-panel' : 'bg-ink'}`}
                                    title="有未保存更改"
                                  />
                                ) : null}
                              </span>
                              <span className={`mt-1 block truncate text-xs ${selected ? 'text-panel/80' : 'text-ink/70'}`}>
                                {script.description || '暂无说明'}
                              </span>
                            </span>
                            <span className={`shrink-0 text-xs tabular-nums ${selected ? 'text-panel/80' : 'text-ink/70'}`}>
                              {enabledCount}/{totalCount}
                            </span>
                          </span>
                          <span className={`mt-2 flex items-center gap-2 text-xs ${selected ? 'text-panel/80' : 'text-ink/70'}`}>
                            <span>{enabledCount > 0 ? `${enabledCount} 个项目启用` : '未启用'}</span>
                            {overrideCount > 0 ? (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>{overrideCount} 个覆盖</span>
                              </>
                            ) : null}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))}
          </div>
        )}
      </div>
    </aside>
  );
}
