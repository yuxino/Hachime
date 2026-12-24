import { useMemo, useState } from 'react';
import { AlertCircle, ChevronDown, ChevronLeft, ChevronRight, FileCheck2, Search } from 'lucide-react';
import { locale } from '../../i18n/locale';
import type { UploadFolder } from './browser-deploy';

const pageSize = 8;

function formatBytes(bytes: number) {
  const unit = bytes < 1024 ? 'B' : bytes < 1024 ** 2 ? 'KB' : 'MB';
  const amount = unit === 'B' ? bytes : bytes / (unit === 'KB' ? 1024 : 1024 ** 2);
  return amount.toLocaleString(locale(), { maximumFractionDigits: 1 }) + ' ' + unit;
}

export function FolderSize({ folder }: { folder: UploadFolder }) {
  const count = folder.files.length.toLocaleString(locale());
  const size = formatBytes(folder.bytes);
  return <>{folder.files.length === 1 ? `1 个文件 · ${size}` : `${count} 个文件 · ${size}`}
    {folder.skipped > 0 && ` · 已排除 ${folder.skipped.toLocaleString(locale())} 个文件`}</>;
}

// Only inspect paths returned by prepareFolder. Do not read or render file contents.
export function PublishDialogFiles({ folder, index }: { folder: UploadFolder; index: string }) {
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const looksLikeSource = useMemo(() => folder.files.some(({ path }) =>
    /^(package\.json|tsconfig\.json|(?:vite|webpack|next)\.config\.[\w.]+)$/i.test(path)), [folder]);
  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return needle ? folder.files.filter(item => item.path.toLowerCase().includes(needle)) : folder.files;
  }, [folder, query]);
  const pages = Math.ceil(matches.length / pageSize);
  return <>
    {looksLikeSource && <div role="alert" className="mt-2 flex gap-2 text-xs leading-5 text-warning-text">
      <AlertCircle className="mt-0.5 shrink-0" size={15} aria-hidden="true" />
      检测到项目配置，可能选中了源码目录。请核对文件，或改选构建后的 dist 或 build。
    </div>}
    <details className="group mt-2 rounded-lg border border-edge/10 px-3 text-xs">
      <summary className="flex min-h-10 cursor-pointer list-none items-center gap-2 [&::-webkit-details-marker]:hidden">
        <FileCheck2 className="shrink-0 text-success-text" size={15} aria-hidden="true" />
        <span className="shrink-0 font-medium">待上传文件</span>
        <span className="ml-auto truncate font-mono text-ink-secondary" title={index}>{index}</span>
        <ChevronDown className="shrink-0 group-open:rotate-180" size={14} aria-hidden="true" />
      </summary>
      {folder.files.length > pageSize && <label className="relative mb-2 block">
        <Search size={15} className="absolute left-2.5 top-3 text-ink-secondary" aria-hidden="true" />
        <input type="search" aria-label="查找文件路径" placeholder="查找文件路径" className="mofu-input !py-2 !pl-8 !text-base sm:!text-sm"
          autoComplete="off" spellCheck={false} value={query}
          onChange={event => { setQuery(event.target.value); setPage(0); }}
          onKeyDown={event => { if (event.key === 'Enter') event.preventDefault(); }} />
      </label>}
      <ul aria-label="待上传文件" className="divide-y divide-edge/10 border-y border-edge/10">
        {matches.slice(page * pageSize, (page + 1) * pageSize).map(({ path, file }) =>
          <li key={path} className="flex items-baseline justify-between gap-3 py-1.5 leading-5">
            <bdi className="min-w-0 break-all font-mono">{path}</bdi>
            <span className="shrink-0 tabular-nums text-ink-secondary">{formatBytes(file.size)}</span>
          </li>)}
      </ul>
      {!matches.length && <p role="status" className="py-2">没有匹配文件，请换个关键词。</p>}
      {pages > 1 && <div className="flex items-center justify-between gap-2 pt-1 text-ink-secondary">
        <button type="button" aria-label="上一页" disabled={!page} className="mofu-icon-button" onClick={() => setPage(page - 1)}>
          <ChevronLeft size={16} />
        </button>
        <span role="status" className="tabular-nums">{(page + 1).toLocaleString(locale())} / {pages.toLocaleString(locale())}</span>
        <button type="button" aria-label="下一页" disabled={page + 1 === pages} className="mofu-icon-button" onClick={() => setPage(page + 1)}>
          <ChevronRight size={16} />
        </button>
      </div>}
      <p className="my-2 leading-5 text-ink-secondary">另由 Hachime 自动生成 meta.json，记录本次发布的文件路径。</p>
    </details>
  </>;
}
