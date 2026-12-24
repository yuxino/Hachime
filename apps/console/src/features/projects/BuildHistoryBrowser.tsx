import { uploadLabel } from './release-history';
import { useState } from 'react';
import { formError } from '../../i18n/locale';
import { isGitLabBuild } from '../../utils/gitlab';
import { isPreviewId, releaseHint, releaseLabel } from '../../utils/release-identity';
import { useInfiniteQuery } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, Loader2, Search } from 'lucide-react';
import { getReleaseBuildPage, type ReleaseBuildHistoryStatus } from '../../utils/api';

type Props = {
  project: string;
  selectedVersion: number | null;
  currentVersion: number | null;
  currentLabel?: string;
  activeRolloutVersion?: number | null;
  offline?: boolean;
  onSelectVersion?: (version: number | null, previewId?: string) => void;
  onClose: () => void;
  formatTimestamp: (value: string | null | undefined) => string;
};

export function BuildHistoryBrowser({ project, selectedVersion, currentVersion, currentLabel, activeRolloutVersion, offline = false, onSelectVersion, onClose, formatTimestamp }: Props) {
  const [draft, setDraft] = useState('');
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<ReleaseBuildHistoryStatus>('all');
  const history = useInfiniteQuery({
    queryKey: ['build-history', project, status, query],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => getReleaseBuildPage(project, { cursor: pageParam, status, query }, signal),
    getNextPageParam: (lastPage) => lastPage.hasMore ? lastPage.nextCursor ?? undefined : undefined,
    staleTime: 15_000,
  });
  const items = [...new Map((history.data?.pages.flatMap((page) => page.items) ?? []).map((build) => [build.version, build])).values()];

  return (
    <div className="flex min-h-0 flex-1 flex-col" aria-label="完整构建历史">
      <div className="space-y-3 border-b border-edge/15 p-3">
        <button type="button" onClick={onClose} className="mofu-btn-ghost h-9 px-2 text-xs"><ArrowLeft className="h-4 w-4" />最近构建</button>
        <form onSubmit={(event) => { event.preventDefault(); setQuery(draft.trim()); }} className="flex gap-1">
          <input aria-label="查找标签、提交号或预览标识" placeholder="标签 / 提交号 / 预览标识" value={draft} onChange={(event) => setDraft(event.target.value)} className="min-w-0 flex-1 rounded-md border border-edge/25 bg-canvas px-2 py-2 text-sm text-ink" />
          <button type="submit" aria-label="搜索构建历史" className="mofu-btn-ghost h-10 w-10 shrink-0 p-0"><Search className="h-4 w-4" /></button>
        </form>
        <select aria-label="筛选历史构建状态" value={status} onChange={(event) => setStatus(event.target.value as ReleaseBuildHistoryStatus)} className="h-10 w-full rounded-md border border-edge/25 bg-canvas px-2 text-sm text-ink">
          <option value="all">全部状态</option><option value="ready">已完成</option><option value="pending">构建中</option><option value="failed">失败</option>
        </select>
        {currentVersion != null ? <button type="button" onClick={() => onSelectVersion?.(currentVersion)} className="break-all text-xs text-ink/65 underline underline-offset-4">定位{offline ? '保留版本' : '当前线上'} {currentLabel ?? `v${currentVersion}`}</button> : null}
      </div>
      <div className="max-h-[60vh] min-h-0 flex-1 overflow-y-auto overscroll-contain lg:max-h-[calc(100vh-280px)] xl:max-h-none">
        {history.error ? <div role="alert" className="border-b border-edge/15 px-3 py-3 text-xs leading-5 text-danger-text">
          {formError(history.error.message)} {items.length > 0 ? '已加载的记录仍保留。' : ''}
          <button type="button" onClick={() => void (history.isFetchNextPageError ? history.fetchNextPage() : history.refetch())} disabled={history.isFetching} className="ml-2 underline underline-offset-4">重试</button>
        </div> : null}
        {history.isPending ? <p role="status" className="flex items-center justify-center gap-2 p-5 text-sm text-ink/60"><Loader2 className="h-4 w-4 animate-spin" />正在读取历史</p> : null}
        {!history.isPending && !history.error && items.length === 0 ? <div className="px-4 py-8 text-sm text-ink/60">没有匹配的构建。{(query || status !== 'all') ? <button type="button" onClick={() => { setDraft(''); setQuery(''); setStatus('all'); }} className="mt-3 block underline underline-offset-4">清空筛选</button> : null}</div> : null}
        <ol aria-label="历史构建记录" className="divide-y divide-edge/15">
          {items.map((build) => {
            const selected = selectedVersion === build.version;
            const current = currentVersion === build.version;
            const label = build.status === 'deleting' ? '待清理' : current ? (offline ? '保留版本' : '当前线上') : build.status === 'failed' ? '失败' : build.status === 'pending' ? '构建中' : uploadLabel(build, activeRolloutVersion);
            const commit = ['commit', 'sha', 'gitCommit'].map((key) => build.buildInfo?.[key]).find((value) => typeof value === 'string');
            const hint = releaseHint(build) ?? (!build.previewId && typeof commit === 'string' ? commit.slice(0, 7) : null);
            return <li key={build.version}><button type="button" onClick={() => isPreviewId(build.previewId)
              ? onSelectVersion?.(build.version, build.previewId) : onSelectVersion?.(build.version)}
              aria-pressed={selected} className={`flex min-h-16 w-full items-center justify-between gap-2 px-4 py-3 text-left ${selected ? 'bg-ink text-canvas' : 'text-ink hover:bg-ink/[0.04]'}`}>
              <span className="min-w-0"><span className="break-all text-sm font-semibold">{releaseLabel(build)} <span className={`ml-1 text-xs font-normal ${!selected && build.status === 'failed' ? 'text-danger-text' : 'opacity-70'}`}>{label}{isGitLabBuild(build) ? ' · GitLab' : ''}</span></span><span className="mt-1 block truncate text-xs opacity-65">{formatTimestamp(build.createdAt)}{hint ? ` · ${hint}` : ''}</span></span>
              <ArrowRight className="h-4 w-4 shrink-0 opacity-50" />
            </button></li>;
          })}
        </ol>
        {history.hasNextPage ? <button type="button" onClick={() => void history.fetchNextPage()} disabled={history.isFetching} className="mofu-btn-ghost min-h-11 w-full border-t border-edge/15 px-3 text-sm">{history.isFetchingNextPage ? '正在读取…' : '加载更早的构建'}</button> : null}
        {items.length > 0 ? <p className="px-3 py-3 text-center text-xs text-ink/55">已加载 {items.length} 条{history.hasNextPage ? '' : ' · 已到末尾'}</p> : null}
      </div>
    </div>
  );
}
