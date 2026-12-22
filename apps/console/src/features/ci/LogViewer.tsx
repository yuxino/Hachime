import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Copy } from 'lucide-react';
import type { NumberedLogLine } from './ci-log';

const MAX_VISIBLE_LINES = 4_000;

export function LogViewer({ lines, active, label }: { lines: readonly NumberedLogLine[]; active: boolean; label: string }) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [following, setFollowing] = useState(true);
  const [pausedStart, setPausedStart] = useState(0);
  const [pausedLastLine, setPausedLastLine] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [hit, setHit] = useState(0);
  const [copyMessage, setCopyMessage] = useState('');
  const normalized = query.toLocaleLowerCase();
  const matches = useMemo(() => normalized
    ? lines.flatMap((line, index) => line.text.toLocaleLowerCase().includes(normalized) ? [index] : [])
    : [], [lines, normalized]);
  const selectedHit = Math.min(hit, Math.max(0, matches.length - 1));
  const matchIndex = matches[selectedHit];
  const lastStart = Math.max(0, lines.length - MAX_VISIBLE_LINES);
  const start = normalized && matchIndex != null
    ? Math.min(lastStart, Math.max(0, matchIndex - 100))
    : following ? lastStart : Math.min(pausedStart, lastStart);
  const visibleLines = lines.slice(start, start + MAX_VISIBLE_LINES);
  const lastLine = lines.at(-1)?.text ?? '';
  const hasNewLines = !following && pausedLastLine !== null && lastLine !== pausedLastLine;

  useEffect(() => {
    const viewport = viewportRef.current;
    if (following && active && !normalized && viewport) viewport.scrollTop = viewport.scrollHeight;
  }, [active, following, lines, normalized]);

  useEffect(() => {
    if (!normalized || matchIndex == null) return;
    viewportRef.current?.querySelector<HTMLElement>(`[data-log-index="${matchIndex}"]`)?.scrollIntoView?.({ block: 'nearest' });
  }, [matchIndex, normalized]);

  function pause() {
    setFollowing(false);
    setPausedStart(start);
    setPausedLastLine(lastLine);
  }

  async function copy() {
    const selection = window.getSelection();
    const selectedText = selection?.anchorNode && selection?.focusNode &&
      viewportRef.current?.contains(selection.anchorNode) && viewportRef.current.contains(selection.focusNode)
      ? selection.toString() : '';
    try {
      await navigator.clipboard.writeText(selectedText || lines.map((line) => line.text).join('\n'));
      setCopyMessage(selectedText ? '已复制所选日志' : '已复制当前已加载日志');
    } catch { setCopyMessage('复制失败，可选择日志文本手动复制。'); }
  }

  return <div>
    <div className="flex flex-wrap items-center gap-2 border-b border-edge/15 px-3 py-2">
      <input type="search" aria-label="在当前已加载日志中搜索" placeholder="查找已加载日志" value={query} onChange={(event) => { pause(); setQuery(event.target.value); setHit(0); }} className="h-9 min-w-0 flex-1 rounded-md border border-edge/25 bg-canvas px-2 text-xs text-ink sm:min-w-40" />
      {normalized ? <><span role="status" className="text-xs text-ink/65">{matches.length ? `${selectedHit + 1} / ${matches.length} 行命中` : '无匹配'}</span><button type="button" aria-label="上一个日志匹配" disabled={!matches.length} onClick={() => setHit((selectedHit - 1 + matches.length) % matches.length)} className="mofu-btn-ghost h-9 w-9 p-0"><ArrowUp className="h-4 w-4" /></button><button type="button" aria-label="下一个日志匹配" disabled={!matches.length} onClick={() => setHit((selectedHit + 1) % matches.length)} className="mofu-btn-ghost h-9 w-9 p-0"><ArrowDown className="h-4 w-4" /></button></> : null}
      <button type="button" aria-label="复制当前已加载日志或所选文本" onClick={() => void copy()} className="mofu-btn-ghost h-9 w-9 p-0"><Copy className="h-4 w-4" /></button>
      {active ? <button type="button" aria-pressed={following && !normalized} onClick={() => { if (following && !normalized) pause(); else { setFollowing(true); setQuery(''); setPausedLastLine(null); } }} className="mofu-btn-ghost min-h-9 px-2 text-xs">{following && !normalized ? '正在跟随最新' : hasNewLines ? '有新日志，恢复跟随' : '恢复跟随最新'}</button> : null}
    </div>
    <div className="flex flex-wrap justify-between gap-2 border-b border-edge/10 px-3 py-1.5 text-xs text-ink/60"><span>搜索范围：当前已加载的 {lines.length} 行</span>{lines.length > MAX_VISIBLE_LINES ? <span>显示第 {lines[start]?.number}–{visibleLines.at(-1)?.number} 行，每次最多 {MAX_VISIBLE_LINES} 行；搜索可定位更早内容。</span> : null}</div>
    {copyMessage ? <p role="status" className="px-3 py-2 text-xs text-ink/70">{copyMessage}</p> : null}
    <div ref={viewportRef} role="region" aria-label={`${label} 日志滚动区域`} tabIndex={0} onScroll={(event) => {
      const element = event.currentTarget;
      const atBottom = element.scrollHeight - element.scrollTop - element.clientHeight <= 24;
      if (!atBottom && following) pause();
      else if (atBottom && !following && !normalized) { setFollowing(true); setPausedLastLine(null); }
    }} className="max-h-96 overflow-auto overscroll-contain bg-ink/[0.025] py-2 font-mono text-xs leading-5 text-ink/80">
      <ol aria-label={`${label} 日志内容`}>
        {visibleLines.map((line, index) => {
          const offset = normalized ? line.text.toLocaleLowerCase().indexOf(normalized) : -1;
          const match = normalized && matchIndex === start + index;
          return <li key={`${line.number}-${start + index}`} data-log-index={start + index} aria-current={match ? 'true' : undefined} className={`grid min-w-max grid-cols-[4rem_minmax(0,1fr)] px-2 ${match ? 'bg-ink/10 outline outline-1 outline-inset outline-edge/30' : 'hover:bg-ink/[0.035]'}`}><span className="select-none pr-3 text-right text-ink/45">{line.number}</span><code className="whitespace-pre pr-4">{offset < 0 ? line.text || ' ' : <>{line.text.slice(0, offset)}<mark className="bg-ink/15 font-semibold text-ink underline underline-offset-2">{line.text.slice(offset, offset + query.length)}</mark>{line.text.slice(offset + query.length)}</>}</code></li>;
        })}
      </ol>
    </div>
  </div>;
}
