import { locale } from '../../i18n/locale';
import { AlertTriangle, Loader2, RotateCcw, Search, SlidersHorizontal, X } from 'lucide-react';
import { useState } from 'react';
import ScriptChangeReviewContent from './ScriptChangeReviewContent';
import type { ScriptDefinitionDraft } from './ScriptDefinitionInspector';
import type { InjectPosition, ScriptProjectStatus, ScriptVariableDefinition } from '../../types';
import {
  buildScriptRolloutRows,
  formatInjectPosition,
  summarizeScriptImpact,
  type ScriptRolloutRow,
} from './script-impact';

export type ScriptRolloutFilter =
  | 'all'
  | 'attention'
  | 'enabled'
  | 'disabled'
  | 'overridden'
  | 'inherited';

export interface ScriptRolloutBoardProps {
  statuses: readonly ScriptProjectStatus[];
  variableDefinitions?: readonly ScriptVariableDefinition[] | null;
  query?: string;
  filter?: ScriptRolloutFilter;
  loading?: boolean;
  error?: string | null;
  actionError?: { project: string; message: string } | null;
  draftDefinition?: { before: ScriptDefinitionDraft; after: ScriptDefinitionDraft };
  pendingProject?: string | null;
  pendingActionKey?: string | null;
  onQueryChange?: (query: string) => void;
  onFilterChange?: (filter: ScriptRolloutFilter) => void;
  onSetProjectEnabled: (status: ScriptProjectStatus, enabled: boolean) => void;
  onConfigureProject: (status: ScriptProjectStatus) => void;
  onChangeInjectPosition: (status: ScriptProjectStatus, position: InjectPosition | null) => void;
  onRestoreInheritance: (status: ScriptProjectStatus) => void;
  onRetry?: () => void;
}

const FILTERS: readonly { key: ScriptRolloutFilter; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'attention', label: '需处理' },
  { key: 'enabled', label: '已启用' },
  { key: 'disabled', label: '已关闭' },
  { key: 'overridden', label: '项目覆盖' },
  { key: 'inherited', label: '继承默认' },
];

function matchesFilter(row: ScriptRolloutRow, filter: ScriptRolloutFilter) {
  switch (filter) {
    case 'attention':
      return row.needsAttention;
    case 'enabled':
      return row.effectiveEnabled;
    case 'disabled':
      return !row.effectiveEnabled;
    case 'overridden':
      return row.source === 'override';
    case 'inherited':
      return row.source === 'inherited';
    case 'all':
      return true;
  }
}

function compareRows(left: ScriptRolloutRow, right: ScriptRolloutRow) {
  if (left.needsAttention !== right.needsAttention) {
    return left.needsAttention ? -1 : 1;
  }

  if (left.source !== right.source) {
    return left.source === 'override' ? -1 : 1;
  }

  if (left.effectiveEnabled !== right.effectiveEnabled) {
    return left.effectiveEnabled ? -1 : 1;
  }

  return left.displayName.localeCompare(right.displayName, locale());
}

function ParameterState({ row }: { row: ScriptRolloutRow }) {
  if (row.parameterState === 'not-required') {
    return <span className="text-ink/35">无需参数</span>;
  }

  if (row.parameterState === 'complete') {
    return (
      <span className="inline-flex items-center gap-1.5 text-ink/70">
        <span className="h-1.5 w-1.5 rounded-full bg-ink" />
        已填写
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-1.5 text-warning-text">
      <AlertTriangle className="h-3.5 w-3.5" />
      <span>待填写 {row.missingVariableKeys.length} 项<span className="mt-1 block break-all text-[11px] font-normal">{row.missingVariableKeys.join('、')}</span></span>
    </span>
  );
}

function EffectiveState({ enabled }: { enabled: boolean }) {
  return (
    <span className={`inline-flex items-center gap-2 font-medium ${enabled ? 'text-ink' : 'text-ink/40'}`}>
      <span className={`h-2 w-2 rounded-full ${enabled ? 'bg-ink' : 'border border-edge/35'}`} />
      {enabled ? '已启用' : '已关闭'}
    </span>
  );
}

function PositionControl({
  row,
  pending,
  onChange,
}: {
  row: ScriptRolloutRow;
  pending: boolean;
  onChange: (position: InjectPosition | null) => void;
}) {
  return (
    <select
      value={row.status.customInjectPosition || ''}
      onChange={(event) => onChange((event.target.value || null) as InjectPosition | null)}
      disabled={pending}
      aria-label={`调整 ${row.displayName} 的注入位置`}
      className="h-11 w-full min-w-0 rounded-md border border-edge/15 bg-panel px-2 text-xs text-ink/70 outline-none transition hover:border-edge/25 focus:border-edge/40 focus:ring-2 focus:ring-ink/10 disabled:opacity-40 md:h-8"
    >
      <option value="">跟随默认 · {formatInjectPosition(row.status.defaultInjectPosition)}</option>
      <option value="head-start">head 开头</option>
      <option value="head-end">head 末尾</option>
      <option value="body-start">body 开头</option>
      <option value="body-end">body 末尾</option>
    </select>
  );
}

function RolloutActions({
  row,
  pending,
  onSetProjectEnabled,
  onConfigure,
  onRestore,
  busy = pending,
}: {
  row: ScriptRolloutRow;
  pending: boolean;
  busy?: boolean;
  onSetProjectEnabled: ScriptRolloutBoardProps['onSetProjectEnabled'];
  onConfigure: () => void;
  onRestore: () => void;
}) {
  const [confirmRestore, setConfirmRestore] = useState(false);
  return (
    <div className="flex flex-wrap items-center justify-end gap-1.5">
      <button
        type="button"
        onClick={onConfigure}
        disabled={busy}
        className="inline-flex h-11 items-center justify-center gap-1.5 rounded-md border border-edge/20 bg-panel px-3 text-xs font-medium text-ink/75 transition hover:bg-raised hover:text-ink disabled:opacity-40 md:h-8 md:px-2.5"
      >
        <SlidersHorizontal className="h-3.5 w-3.5" />
        参数
      </button>
      {row.canRestoreInheritance ? (
        <button
          type="button"
          onClick={() => setConfirmRestore(true)}
          disabled={busy}
          title={`恢复继承会移除本项目的启停、注入位置和 ${row.status.localVariableKeys.length} 项参数覆盖`}
          className="inline-flex h-11 items-center justify-center gap-1.5 rounded-md border border-edge/20 bg-panel px-3 text-xs font-medium text-ink/55 transition hover:bg-raised hover:text-ink disabled:opacity-40 md:h-8 md:px-2.5"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          恢复继承
        </button>
      ) : (
        <button
          type="button"
          onClick={() => onSetProjectEnabled(row.status, row.effectiveEnabled)}
          disabled={busy}
          title="保持当前开关状态，以后不再跟随共享默认"
          className="inline-flex h-11 items-center rounded-md border border-edge/20 bg-panel px-3 text-xs font-medium text-ink/65 transition hover:bg-raised hover:text-ink disabled:opacity-40 md:h-8 md:px-2.5"
        >
          {row.effectiveEnabled ? '固定为启用' : '固定为关闭'}
        </button>
      )}
      <button
        type="button"
        onClick={() => onSetProjectEnabled(row.status, !row.effectiveEnabled)}
        disabled={busy}
        aria-label={`${row.effectiveEnabled ? '关闭' : '启用'} ${row.displayName} 的脚本`}
        className={`inline-flex h-11 min-w-[64px] items-center justify-center rounded-md px-3 text-xs font-semibold transition disabled:opacity-40 md:h-8 md:min-w-[58px] md:px-2.5 ${
          row.effectiveEnabled
            ? 'border border-edge/20 bg-panel text-ink/65 hover:bg-raised hover:text-ink'
            : 'bg-ink text-panel hover:bg-ink/90'
        }`}
      >
        {pending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : row.effectiveEnabled ? '关闭' : '启用'}
      </button>
      {confirmRestore && row.canRestoreInheritance ? (
        <div className="w-full border-t border-edge/15 pt-3 text-left">
          <p className="text-xs leading-5 text-ink/60">
            {row.status.defaultEnabled ? '恢复后将启用脚本。' : '恢复后将关闭脚本。'}
            注入位置跟随默认，并删除本项目参数：{row.status.localVariableKeys.join('、') || '无'}。
          </p>
          <div className="mt-2 flex justify-end gap-2">
            <button type="button" disabled={busy} onClick={() => setConfirmRestore(false)} className="mofu-btn-ghost min-h-9 px-2 text-xs">保留覆盖</button>
            <button type="button" disabled={busy} onClick={() => { setConfirmRestore(false); onRestore(); }} className="mofu-btn-primary min-h-9 px-2 text-xs">确认恢复继承</button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export default function ScriptRolloutBoard({
  statuses,
  variableDefinitions = [],
  query,
  filter,
  loading = false,
  error = null,
  actionError = null,
  draftDefinition,
  pendingProject = null,
  pendingActionKey = null,
  onQueryChange,
  onFilterChange,
  onSetProjectEnabled,
  onConfigureProject,
  onChangeInjectPosition,
  onRestoreInheritance,
  onRetry,
}: ScriptRolloutBoardProps) {
  const [internalQuery, setInternalQuery] = useState('');
  const [internalFilter, setInternalFilter] = useState<ScriptRolloutFilter>('all');
  const activeQuery = query ?? internalQuery;
  const activeFilter = filter ?? internalFilter;
  const normalizedQuery = activeQuery.trim().toLowerCase();
  const summary = summarizeScriptImpact(statuses, variableDefinitions);
  const rows = buildScriptRolloutRows(statuses, variableDefinitions)
    .filter((row) => matchesFilter(row, activeFilter))
    .filter((row) => {
      if (!normalizedQuery) {
        return true;
      }

      return [row.displayName, row.project, row.status.liveDomain || '']
        .join(' ')
        .toLowerCase()
        .includes(normalizedQuery);
    })
    .sort(compareRows);

  function updateQuery(nextQuery: string) {
    if (query === undefined) {
      setInternalQuery(nextQuery);
    }
    onQueryChange?.(nextQuery);
  }

  function updateFilter(nextFilter: ScriptRolloutFilter) {
    if (filter === undefined) {
      setInternalFilter(nextFilter);
    }
    onFilterChange?.(nextFilter);
  }

  return (
    <section className="flex h-full min-h-0 flex-col bg-panel text-ink" aria-labelledby="script-rollout-title">
      <div className="shrink-0 border-b border-edge/15 px-4 py-4 md:px-5">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <p id="script-rollout-title" className="text-sm font-semibold text-ink">生效范围</p>
            <p className="mt-1 text-sm text-ink/40">
              {summary.enabledProjectCount} 个启用 · {summary.overriddenProjectCount} 个项目覆盖
              {summary.missingParameterProjectCount > 0 ? ` · ${summary.missingParameterProjectCount} 个待填参数` : ''}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-ink/40" aria-label="投放摘要">
            <span>{summary.inheritedProjectCount} 个继承默认</span>
            <span>{summary.disabledProjectCount} 个关闭</span>
            <span>{summary.totalProjectCount} 个项目</span>
          </div>
        </div>

        <div className="mt-4 flex flex-col gap-3 xl:flex-row xl:items-center">
          <label className="relative block min-w-0 flex-1">
            <span className="sr-only">搜索投放项目</span>
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink/35" />
            <input
              type="search"
              name="script-rollout-search"
              value={activeQuery}
              onChange={(event) => updateQuery(event.target.value)}
              placeholder="搜索项目、标识或域名"
              className="h-11 w-full rounded-lg border border-edge/15 bg-raised pl-9 pr-9 text-sm text-ink outline-none transition placeholder:text-ink/25 hover:border-edge/25 focus:border-edge/40 focus:ring-2 focus:ring-ink/10"
            />
            {activeQuery ? (
              <button
                type="button"
                onClick={() => updateQuery('')}
                aria-label="清除项目搜索"
                className="absolute right-1.5 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-ink/40 transition hover:bg-ink/10 hover:text-ink"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            ) : null}
          </label>
          <div className="flex gap-1 overflow-x-auto pb-0.5" aria-label="筛选项目投放">
            {FILTERS.map((item) => (
              <button
                key={item.key}
                type="button"
                aria-pressed={activeFilter === item.key}
                onClick={() => updateFilter(item.key)}
                className={`inline-flex min-h-11 shrink-0 items-center rounded-md px-3 py-1.5 text-xs font-medium transition md:min-h-0 md:px-2.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/30 ${
                  activeFilter === item.key
                    ? item.key === 'attention' && summary.missingParameterProjectCount > 0
                      ? 'bg-warning text-white'
                      : 'bg-ink text-panel'
                    : 'text-ink/45 hover:bg-ink/[0.06] hover:text-ink'
                }`}
              >
                {item.label}
                {item.key === 'attention' && summary.missingParameterProjectCount > 0
                  ? ` ${summary.missingParameterProjectCount}`
                  : ''}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="border-b border-edge/15 px-4 py-3 md:px-5">
          <p className="text-xs leading-5 text-ink/50">这里的修改立即生效，共享草稿除外。项目和独立环境分别设置开关。即使与默认值相同，也会保留单独设置。</p>
          {draftDefinition ? <details className="mt-3 border-t border-edge/15 pt-3"><summary className="cursor-pointer text-sm font-medium text-ink">预览未应用草稿的项目影响</summary><div className="mt-4"><ScriptChangeReviewContent before={draftDefinition.before} after={draftDefinition.after} statuses={statuses} loading={loading} error={error} onRetry={onRetry} /></div></details> : null}
        </div>
        {loading ? (
          <div className="flex h-48 items-center justify-center text-sm text-ink/45" role="status">
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            加载项目投放中
          </div>
        ) : error ? (
          <div className="m-4 rounded-lg border border-danger/20 bg-danger/[0.06] p-5">
            <p className="text-sm font-semibold text-danger-text">投放状态加载失败</p>
            <p className="mt-2 text-sm leading-6 text-danger-text/70">{error}</p>
            {onRetry ? (
              <button
                type="button"
                onClick={onRetry}
                className="mt-4 rounded-lg border border-danger/25 px-3 py-2 text-sm font-medium text-danger-text transition hover:bg-danger/10"
              >
                重试投放数据
              </button>
            ) : null}
          </div>
        ) : rows.length === 0 ? (
          <div className="m-4 flex min-h-48 items-center justify-center rounded-lg border border-dashed border-edge/20 bg-raised px-5 text-center">
            <div>
              <p className="text-sm font-medium text-ink/70">
                {statuses.length === 0 ? '还没有可投放的项目' : '没有匹配的项目'}
              </p>
              <p className="mt-2 text-xs leading-5 text-ink/35">
                {statuses.length === 0 ? '项目创建后会出现在这里，脚本仍保持当前默认规则。' : '调整筛选或清除搜索后再试。'}
              </p>
            </div>
          </div>
        ) : (
          <>
            <div className="space-y-2 p-3 md:hidden">
              {rows.map((row) => {
                const pending =
                  pendingProject === row.project || pendingActionKey === `quick-toggle-${row.project}`;
                const positionPending = pendingActionKey === `position-${row.project}`;
                return (
                  <article key={row.project} className="rounded-lg border border-edge/15 bg-raised p-4">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-ink">{row.displayName}</p>
                        <p className="mt-1 truncate font-mono text-xs text-ink/35">{row.project}{row.status.isEnvironment && <span className="ml-2 font-sans text-ink/65">独立环境</span>}</p>
                      </div>
                      <EffectiveState enabled={row.effectiveEnabled} />
                    </div>
                    <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 border-y border-edge/15 py-3 text-xs">
                      <div>
                        <dt className="text-ink/30">规则来源</dt>
                        <dd className="mt-1 text-ink/65">{row.source === 'inherited' ? '继承默认' : '项目覆盖'}</dd>
                      </div>
                      <div>
                        <dt className="text-ink/30">注入位置</dt>
                        <dd className="mt-1">
                          <PositionControl
                            row={row}
                            pending={positionPending || pendingProject != null || pendingActionKey != null}
                            onChange={(position) => onChangeInjectPosition(row.status, position)}
                          />
                        </dd>
                      </div>
                      <div className="col-span-2">
                        <dt className="text-ink/30">参数</dt>
                        <dd className="mt-1"><ParameterState row={row} /></dd>
                      </div>
                    </dl>
                    <div className="mt-3">
                      <RolloutActions
                        row={row}
                        pending={pending}
                        busy={pendingProject != null || pendingActionKey != null}
                        onSetProjectEnabled={onSetProjectEnabled}
                        onConfigure={() => onConfigureProject(row.status)}
                        onRestore={() => onRestoreInheritance(row.status)}
                      />
                      {actionError?.project === row.project ? <p role="alert" className="mt-3 text-xs leading-5 text-danger-text">操作未完成：{actionError.message}。可重新操作。</p> : null}
                    </div>
                  </article>
                );
              })}
            </div>

            <table className="hidden w-full table-fixed border-collapse text-left text-sm md:table">
              <caption className="sr-only">脚本在各项目中的有效状态与覆盖配置</caption>
              <thead className="sticky top-0 z-10 bg-raised text-[11px] font-semibold uppercase tracking-[0.12em] text-ink/30">
                <tr className="border-b border-edge/15">
                  <th scope="col" className="w-[24%] px-4 py-3">项目</th>
                  <th scope="col" className="w-[12%] px-3 py-3">状态</th>
                  <th scope="col" className="w-[13%] px-3 py-3">来源</th>
                  <th scope="col" className="w-[14%] px-3 py-3">位置</th>
                  <th scope="col" className="w-[15%] px-3 py-3">参数</th>
                  <th scope="col" className="w-[22%] px-4 py-3 text-right">操作</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const pending =
                    pendingProject === row.project || pendingActionKey === `quick-toggle-${row.project}`;
                  const positionPending = pendingActionKey === `position-${row.project}`;
                  return (
                    <tr key={row.project} className="border-b border-edge/15 transition hover:bg-raised">
                      <th scope="row" className="px-4 py-3.5 font-normal">
                        <p className="truncate font-semibold text-ink">{row.displayName}</p>
                        <p className="mt-1 truncate font-mono text-xs text-ink/30">{row.project}{row.status.isEnvironment && <span className="ml-2 font-sans text-ink/65">独立环境</span>}</p>
                      </th>
                      <td className="px-3 py-3.5 text-xs"><EffectiveState enabled={row.effectiveEnabled} /></td>
                      <td className="px-3 py-3.5 text-xs text-ink/60">
                        {row.source === 'inherited' ? '继承默认' : '项目覆盖'}
                      </td>
                      <td className="px-3 py-3.5 text-xs text-ink/60">
                        <PositionControl
                          row={row}
                          pending={positionPending || pendingProject != null || pendingActionKey != null}
                          onChange={(position) => onChangeInjectPosition(row.status, position)}
                        />
                      </td>
                      <td className="px-3 py-3.5 text-xs"><ParameterState row={row} /></td>
                      <td className="px-4 py-3.5">
                        <RolloutActions
                          row={row}
                          pending={pending}
                          busy={pendingProject != null || pendingActionKey != null}
                          onSetProjectEnabled={onSetProjectEnabled}
                          onConfigure={() => onConfigureProject(row.status)}
                          onRestore={() => onRestoreInheritance(row.status)}
                        />
                        {actionError?.project === row.project ? <p role="alert" className="mt-2 text-xs leading-5 text-danger-text">操作未完成：{actionError.message}。可重新操作。</p> : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </>
        )}
      </div>
    </section>
  );
}
