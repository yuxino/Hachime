import { useContext, useEffect, useRef, type RefObject } from 'react';
import { UNSAFE_DataRouterContext, useBlocker } from 'react-router-dom';

type Props = { dirty: boolean; onDiscard: () => void; allowedPathRef?: RefObject<string | null> };
export function DraftNavigationGuard({ dirty, onDiscard, allowedPathRef }: Props) {
  const router = useContext(UNSAFE_DataRouterContext);
  useEffect(() => {
    if (!dirty) return;
    const beforeUnload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', beforeUnload);
    return () => window.removeEventListener('beforeunload', beforeUnload);
  }, [dirty]);
  return router ? <RouterDraftGuard dirty={dirty} onDiscard={onDiscard} allowedPathRef={allowedPathRef} /> : null;
}

function RouterDraftGuard({ dirty, onDiscard, allowedPathRef }: Props) {
  const blocker = useBlocker(({ currentLocation, nextLocation }) => {
    if (allowedPathRef?.current === nextLocation.pathname) { allowedPathRef.current = null; return false; }
    return dirty && currentLocation.pathname !== nextLocation.pathname;
  });
  const dialog = useRef<HTMLDivElement>(null);
  const blocked = blocker.state === 'blocked';
  useEffect(() => {
    if (!blocked) return;
    const opener = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    dialog.current?.querySelector<HTMLButtonElement>('button')?.focus();
    return () => { document.body.style.overflow = overflow; if (opener?.isConnected) opener.focus(); };
  }, [blocked]);
  if (blocker.state !== 'blocked') return null;
  return <div className="fixed inset-0 z-[90] flex items-center justify-center bg-ink/30 p-4">
    <div ref={dialog} role="alertdialog" aria-modal="true" aria-labelledby="draft-leave-title" aria-describedby="draft-leave-description" className="w-full max-w-md rounded-xl border border-edge/20 bg-panel p-6 shadow-[var(--modal-shadow)]" onKeyDown={event => {
      if (event.key === 'Escape') { event.preventDefault(); blocker.reset(); }
      if (event.key === 'Tab') {
        const buttons = dialog.current?.querySelectorAll('button');
        const first = buttons?.[0], last = buttons?.[buttons.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    }}>
      <h2 id="draft-leave-title" className="text-lg font-semibold">还有未保存的修改</h2>
      <p id="draft-leave-description" className="mt-3 text-sm leading-6 text-ink/60">离开后会丢弃当前草稿。可以继续编辑，保存后再离开。</p>
      <div className="mt-6 flex flex-wrap justify-end gap-2"><button type="button" className="mofu-btn-ghost min-h-11" onClick={() => blocker.reset()}>继续编辑</button><button type="button" className="mofu-btn-primary min-h-11" onClick={() => { onDiscard(); blocker.proceed(); }}>丢弃并离开</button></div>
    </div>
  </div>;
}
