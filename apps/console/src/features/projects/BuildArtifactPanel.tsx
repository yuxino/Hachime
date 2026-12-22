import { useMemo, useState, type ReactNode } from 'react';
import {
  ArrowUpRight,
  Braces,
  Check,
  Copy,
  File,
  FileCode2,
  FileText,
  HardDrive,
  Image as ImageIcon,
  Loader2,
  PackageOpen,
  RefreshCw,
  Search,
  Type,
} from 'lucide-react';
import type { ReleaseBuild } from '../../types';
import type {
  ReleaseArtifactFile,
  ReleaseArtifactFileKind,
  ReleaseArtifactManifest,
} from '../../utils/release-artifact-manifest';

type BuildArtifactPanelProps = {
  build: ReleaseBuild;
  manifest?: ReleaseArtifactManifest | null;
  isLoading?: boolean;
  error?: string | null;
  onRefresh?: () => void;
  formatTimestamp?: (value: string | null | undefined) => string;
  className?: string;
};

const FILES_PER_PAGE = 100;

export function BuildArtifactPanel({
  build,
  manifest = null,
  isLoading = false,
  error = null,
  onRefresh,
  formatTimestamp = defaultFormatTimestamp,
  className = '',
}: BuildArtifactPanelProps) {
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<ReleaseArtifactFileKind | 'all'>('all');
  const [sort, setSort] = useState<'path' | 'path-desc' | 'type'>('path');
  const [page, setPage] = useState(1);
  const recordedFileCount = getBuildNumber(build.buildInfo, 'fileCount');
  const outputDirectory = manifest?.outputDirectory || getBuildText(build.buildInfo, 'artifactDir') || '-';
  const normalizedQuery = query.trim().toLowerCase();
  const matchingFiles = useMemo(() => {
    if (!manifest) return [];
    return manifest.files.filter((file) => (kind === 'all' || file.kind === kind) && file.path.toLowerCase().includes(normalizedQuery))
      .sort((left, right) => sort === 'type'
        ? left.kind.localeCompare(right.kind) || left.path.localeCompare(right.path)
        : (sort === 'path-desc' ? -1 : 1) * left.path.localeCompare(right.path));
  }, [manifest, normalizedQuery, kind, sort]);
  const pageCount = Math.max(1, Math.ceil(matchingFiles.length / FILES_PER_PAGE));
  const currentPage = Math.min(page, pageCount);
  const visibleFiles = matchingFiles.slice((currentPage - 1) * FILES_PER_PAGE, currentPage * FILES_PER_PAGE);
  const displayedFileCount = manifest?.files.length ?? recordedFileCount;

  return (
    <section
      aria-label={`v${build.version} 构建产物`}
      className={`flex min-h-0 flex-col overflow-hidden bg-panel ${className}`}
    >
      <header className="flex flex-col gap-4 border-b border-edge/15 px-4 py-4 sm:flex-row sm:items-start sm:justify-between md:px-5">
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-ink">构建产物</h2>
          <p className="mt-1 text-sm leading-6 text-ink/60">当前选中版本的静态资源；支持浏览完整清单。</p>
        </div>
        {onRefresh ? (
          <button
            type="button"
            onClick={onRefresh}
            disabled={isLoading}
            aria-label="刷新构建产物"
            className="mofu-btn-ghost h-10 shrink-0 px-3"
          >
            <RefreshCw className={`h-4 w-4 ${isLoading ? 'animate-spin' : ''}`} />
            刷新
          </button>
        ) : null}
      </header>

      <dl className="grid grid-cols-2 border-b border-edge/15 xl:grid-cols-4">
        <ArtifactSummary label="类型" value="静态站点" />
        <ArtifactSummary label="输出目录" value={outputDirectory} mono className="border-l" />
        <ArtifactSummary
          label="文件"
          value={displayedFileCount == null ? '-' : `${displayedFileCount} 项`}
          mono
          className="border-t xl:border-l xl:border-t-0"
        />
        <ArtifactSummary
          label="发布于"
          value={formatTimestamp(manifest?.uploadedAt || build.createdAt)}
          className="border-l border-t xl:border-t-0"
        />
      </dl>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3 sm:p-4">
        {build.ossPrefix ? (
          <div className="mb-3 flex min-w-0 items-center gap-2 rounded-lg border border-edge/15 bg-canvas px-3 py-2.5 text-xs text-ink/45">
            <HardDrive className="h-4 w-4 shrink-0" />
            <span className="shrink-0">发布位置</span>
            <span className="min-w-0 truncate font-mono text-ink/60" title={build.ossPrefix}>{build.ossPrefix}</span>
          </div>
        ) : null}

        {isLoading && !manifest ? (
          <ArtifactMessage
            icon={<Loader2 className="h-6 w-6 animate-spin" />}
            title="正在读取产物清单"
            description="从该版本自己的发布目录读取真实文件路径。"
          />
        ) : manifest ? (
          <>
            {error ? (
              <p className="mb-3 rounded-lg border border-warning/25 bg-warning/10 px-3 py-2 text-xs leading-5 text-warning-text" role="alert">
                暂时无法更新，下面保留上一次读取的清单：{error}
              </p>
            ) : null}

            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <label className="relative block min-w-0 flex-1">
                <span className="sr-only">筛选版本资源</span>
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink/30" />
                <input
                  type="search"
                  value={query}
                  onChange={(event) => { setQuery(event.target.value); setPage(1); }}
                  placeholder="按文件路径筛选"
                  className="h-10 w-full rounded-lg border border-edge/15 bg-canvas pl-9 pr-3 text-sm text-ink outline-none placeholder:text-ink/30 focus:border-edge/35"
                />
              </label>
              <p className="shrink-0 text-xs text-ink/40">
                {normalizedQuery || kind !== 'all' ? `${matchingFiles.length} 项匹配 / ` : ''}{manifest.files.length} 项资源
              </p>
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-2">
              <select aria-label="筛选资源类型" value={kind} onChange={(event) => { setKind(event.target.value as ReleaseArtifactFileKind | 'all'); setPage(1); }} className="h-10 rounded-md border border-edge/25 bg-canvas px-2 text-sm text-ink">
                <option value="all">全部类型</option>
                {(['html', 'javascript', 'stylesheet', 'image', 'font', 'data', 'worker', 'other'] as const).map((value) => <option key={value} value={value}>{artifactKindLabel(value)}</option>)}
              </select>
              <select aria-label="资源排序" value={sort} onChange={(event) => { setSort(event.target.value as typeof sort); setPage(1); }} className="h-10 rounded-md border border-edge/25 bg-canvas px-2 text-sm text-ink">
                <option value="path">路径升序</option><option value="path-desc">路径降序</option><option value="type">按类型</option>
              </select>
              {normalizedQuery || kind !== 'all' ? <button type="button" onClick={() => { setQuery(''); setKind('all'); setPage(1); }} className="mofu-btn-ghost h-10 px-2 text-xs">清空筛选</button> : null}
            </div>

            {matchingFiles.length === 0 ? (
              <ArtifactMessage
                icon={<Search className="h-6 w-6" />}
                title={manifest.files.length === 0 ? '产物清单为空' : '没有匹配的资源'}
                description={manifest.files.length === 0 ? '已成功读取清单，但里面没有文件。' : '调整文件名、目录或类型筛选。'}
              />
            ) : (
              <div className="mt-3 rounded-lg border border-edge/15">
                <ol aria-label={`v${build.version} 版本资源`} className="divide-y divide-edge/10">
                  {visibleFiles.map((file) => <ArtifactFileRow key={file.path} file={file} />)}
                </ol>
              </div>
            )}

            {matchingFiles.length > 0 ? <nav aria-label="资源分页" className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-edge/15 pt-3">
              <p className="text-xs text-ink/60">显示 {(currentPage - 1) * FILES_PER_PAGE + 1}–{Math.min(currentPage * FILES_PER_PAGE, matchingFiles.length)} / {matchingFiles.length} 项</p>
              {pageCount > 1 ? <div className="flex items-center gap-2"><button type="button" disabled={currentPage === 1} onClick={() => setPage(currentPage - 1)} className="mofu-btn-ghost min-h-11 px-3 text-xs">上一页</button><span className="text-xs text-ink/60">{currentPage} / {pageCount}</span><button type="button" disabled={currentPage === pageCount} onClick={() => setPage(currentPage + 1)} className="mofu-btn-ghost min-h-11 px-3 text-xs">下一页</button></div> : null}
            </nav> : null}

            {recordedFileCount != null && recordedFileCount !== manifest.files.length ? (
              <p className="mt-3 rounded-lg border border-warning/25 bg-warning/10 px-3 py-2 text-xs leading-5 text-warning-text">
                构建记录为 {recordedFileCount} 项，当前清单列出 {manifest.files.length} 项；请刷新确认发布目录状态。
              </p>
            ) : null}
          </>
        ) : (
          <ArtifactMessage
            icon={<PackageOpen className="h-7 w-7" />}
            title={build.status === 'failed' ? '这次构建没有可用产物' : '逐项产物清单不可用'}
            description={build.status === 'failed'
              ? build.failureReason || '构建失败，未生成可发布的版本资源。'
              : error || (recordedFileCount != null
                ? `构建记录确认共有 ${recordedFileCount} 个文件，但这个旧版本没有保存逐项清单。`
                : '这个版本没有公开的资源清单。')}
            action={onRefresh && build.status !== 'failed' ? (
              <button type="button" onClick={onRefresh} className="mofu-btn-ghost mt-4 h-10 px-3">
                <RefreshCw className="h-4 w-4" />
                重新读取
              </button>
            ) : null}
          />
        )}
      </div>
    </section>
  );
}

function ArtifactSummary({
  label,
  value,
  mono = false,
  className = '',
}: {
  label: string;
  value: string;
  mono?: boolean;
  className?: string;
}) {
  return (
    <div className={`min-w-0 border-edge/10 px-4 py-3.5 xl:px-5 ${className}`}>
      <dt className="text-[10px] font-semibold uppercase tracking-[0.14em] text-ink/30">{label}</dt>
      <dd className={`mt-1.5 truncate text-sm font-medium text-ink/70 ${mono ? 'font-mono' : ''}`} title={value}>{value}</dd>
    </div>
  );
}

function ArtifactFileRow({ file }: { file: ReleaseArtifactFile }) {
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const copyPath = async () => {
    try { await navigator.clipboard.writeText(file.path); setCopyState('copied'); }
    catch { setCopyState('failed'); }
  };
  return (
    <li className="grid min-h-12 grid-cols-[28px_minmax(0,1fr)_auto] items-center gap-2.5 px-3 py-2.5 sm:px-4">
      <span className="flex h-7 w-7 items-center justify-center rounded-md bg-ink/[0.045] text-ink/45">
        <ArtifactFileIcon kind={file.kind} />
      </span>
      <div className="min-w-0">
        <p className="truncate font-mono text-xs text-ink/70" title={file.path}>{file.path}</p>
        <p className="mt-0.5 text-[10px] uppercase tracking-[0.08em] text-ink/30">{artifactKindLabel(file.kind)}</p>
        {copyState === 'failed' ? <p role="status" className="mt-1 text-xs text-danger-text">复制失败，请选择上方路径手动复制。</p> : null}
      </div>
      <div className="flex items-center gap-1">
      <button type="button" onClick={() => void copyPath()} aria-label={`${copyState === 'copied' ? '已复制路径' : '复制路径'} ${file.path}`} title={copyState === 'copied' ? '已复制路径' : '复制路径'} className="mofu-btn-ghost h-10 w-10 p-0">{copyState === 'copied' ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}</button>
      <a
        href={file.url}
        target="_blank"
        rel="noreferrer"
        aria-label={`打开资源 ${file.path}`}
        className="inline-flex h-10 w-10 items-center justify-center rounded-md text-ink/65 transition hover:bg-ink/[0.05] hover:text-ink"
      >
        <ArrowUpRight className="h-3.5 w-3.5" />
      </a>
      </div>
    </li>
  );
}

function ArtifactMessage({
  icon,
  title,
  description,
  action,
}: {
  icon: ReactNode;
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex min-h-52 flex-col items-center justify-center border border-dashed border-edge/20 bg-canvas px-6 text-center">
      <span className="text-ink/25">{icon}</span>
      <p className="mt-3 text-sm font-semibold text-ink">{title}</p>
      <p className="mt-1 max-w-md text-sm leading-6 text-ink/40">{description}</p>
      {action}
    </div>
  );
}

function ArtifactFileIcon({ kind }: { kind: ReleaseArtifactFileKind }) {
  const className = 'h-4 w-4';
  if (kind === 'html') return <FileCode2 className={className} />;
  if (kind === 'javascript' || kind === 'worker') return <Braces className={className} />;
  if (kind === 'stylesheet') return <FileText className={className} />;
  if (kind === 'image') return <ImageIcon className={className} />;
  if (kind === 'font') return <Type className={className} />;
  if (kind === 'data') return <FileText className={className} />;
  return <File className={className} />;
}

function artifactKindLabel(kind: ReleaseArtifactFileKind) {
  if (kind === 'html') return 'HTML';
  if (kind === 'javascript') return 'JavaScript';
  if (kind === 'stylesheet') return 'Stylesheet';
  if (kind === 'image') return 'Image';
  if (kind === 'font') return 'Font';
  if (kind === 'data') return 'Data';
  if (kind === 'worker') return 'Worker';
  return 'File';
}

function getBuildText(buildInfo: Record<string, unknown> | null | undefined, key: string) {
  const value = buildInfo?.[key];
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function getBuildNumber(buildInfo: Record<string, unknown> | null | undefined, key: string) {
  const value = Number(buildInfo?.[key]);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function defaultFormatTimestamp(value: string | null | undefined) {
  if (!value) return '-';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}
