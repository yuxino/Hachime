import { releaseLabel } from '../utils/release-identity';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Loader2, X } from 'lucide-react';
import type { ReleaseBuild } from '../types';

function restoreFocus(
  preferred: HTMLElement | null,
  fallbackRef?: Readonly<{ current: HTMLElement | null }>,
) {
  const focusTarget = preferred?.isConnected ? preferred : fallbackRef?.current;
  focusTarget?.focus();
}

export interface ReleaseConfirmationDialogProps {
  build: ReleaseBuild;
  pending: boolean;
  error?: string | null;
  description?: ReactNode;
  returnFocusTo?: HTMLElement | null;
  fallbackFocusRef?: Readonly<{ current: HTMLElement | null }>;
  onCancel: () => void;
  onConfirm: () => void;
}

export default function ReleaseConfirmationDialog({
  build,
  pending,
  error = null,
  description,
  returnFocusTo = null,
  fallbackFocusRef,
  onCancel,
  onConfirm,
}: ReleaseConfirmationDialogProps) {
  const titleId = useId();
  const descriptionId = useId();
  const errorId = useId();
  const dialogRef = useRef<HTMLElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  const [confirmation, setConfirmation] = useState({ buildId: build.id, text: '' });
  const versionLabel = releaseLabel(build);
  const confirmationText = confirmation.buildId === build.id ? confirmation.text : '';
  const canConfirm = !pending && confirmationText.trim() === versionLabel;

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    inputRef.current?.focus();
    return () => {
      document.body.style.overflow = previousOverflow;
      restoreFocus(returnFocusTo, fallbackFocusRef);
    };
  }, [fallbackFocusRef, returnFocusTo]);

  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-ink/30 px-4 py-8"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !pending) onCancel();
      }}
    >
      <section
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-busy={pending}
        aria-labelledby={titleId}
        aria-describedby={`${descriptionId}${error ? ` ${errorId}` : ''}`}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && !pending) {
            event.preventDefault();
            onCancel();
            return;
          }
          if (event.key !== 'Tab' || !dialogRef.current) return;

          const focusable = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(
            'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [href], [tabindex]:not([tabindex="-1"])',
          ));
          const first = focusable[0];
          const last = focusable.at(-1);
          if (event.shiftKey && document.activeElement === first && last) {
            event.preventDefault();
            last.focus();
          } else if (!event.shiftKey && document.activeElement === last && first) {
            event.preventDefault();
            first.focus();
          }
        }}
        className="mofu-card w-full max-w-md overflow-hidden shadow-[var(--modal-shadow)]"
      >
        <div className="flex items-start justify-between gap-4 border-b border-edge/15 px-5 py-5">
          <div>
            <h2 id={titleId} className="font-heading text-lg font-semibold text-ink">
              {`全量发布 ${versionLabel}？`}
            </h2>
            <div id={descriptionId} className="mt-2 text-sm leading-6 text-ink/55">
              {description ?? `${versionLabel} 会成为新的线上稳定版，所有访问者都将使用它。`}
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={pending}
            className="mofu-btn-ghost h-9 w-9 shrink-0 p-0"
            aria-label="关闭全量发布确认窗口"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 px-5 py-5">
          {error ? (
            <div
              ref={errorRef}
              id={errorId}
              role="alert"
              tabIndex={-1}
              className="rounded-xl border border-danger/25 bg-danger/10 px-4 py-3 text-sm leading-6 text-danger-text outline-none"
            >
              {error}
            </div>
          ) : null}
          <label className="block">
            <span className="mb-2 block text-sm font-medium text-ink">
              {`输入 ${versionLabel} 确认`}
            </span>
            <input
              ref={inputRef}
              value={confirmationText}
              onChange={(event) => setConfirmation({ buildId: build.id, text: event.target.value })}
              readOnly={pending}
              className="mofu-input font-mono"
              autoComplete="off"
              spellCheck={false}
              aria-label={`输入 ${versionLabel} 确认`}
            />
          </label>
          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="button"
              onClick={onCancel}
              disabled={pending}
              className="mofu-btn-ghost px-4 py-2.5"
            >
              取消
            </button>
            <button
              type="button"
              onClick={onConfirm}
              disabled={!canConfirm}
              className="mofu-btn-danger px-4 py-2.5"
            >
              {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              确认全量发布
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
