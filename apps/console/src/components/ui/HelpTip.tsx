import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Info } from 'lucide-react';

let closeCurrentTip: (() => void) | undefined;

/** Short, non-interactive help. Hover or focus to read; tap to keep it open. */
export function HelpTip({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const tip = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pinned = useRef(false);
  const [open, setOpen] = useState(false);
  const [portalHost, setPortalHost] = useState<HTMLElement | null>(null);
  const [position, setPosition] = useState({ top: 0, left: 0 });
  const cancelClose = useCallback(() => clearTimeout(timer.current), []);
  const close = useCallback(() => {
    cancelClose();
    pinned.current = false;
    setOpen(false);
  }, [cancelClose]);
  function show() {
    cancelClose();
    if (closeCurrentTip !== close) closeCurrentTip?.();
    closeCurrentTip = close;
    setPortalHost(trigger.current?.closest('dialog') ?? document.body);
    setOpen(true);
  }
  function leave() {
    if (!pinned.current && document.activeElement !== trigger.current) timer.current = setTimeout(close, 120);
  }
  useLayoutEffect(() => {
    if (!open || !trigger.current || !tip.current) return;
    const anchor = trigger.current.getBoundingClientRect();
    const bounds = tip.current.getBoundingClientRect();
    const below = anchor.bottom + 6;
    setPosition({
      left: Math.max(12, Math.min(anchor.left, window.innerWidth - bounds.width - 12)),
      top: below + bounds.height <= window.innerHeight - 12 ? below : Math.max(12, anchor.top - bounds.height - 6),
    });
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!trigger.current?.contains(event.target as Node) && !tip.current?.contains(event.target as Node)) close();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
    };
    const scroll = (event: Event) => { if (!tip.current?.contains(event.target as Node)) close(); };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape, true);
    document.addEventListener('scroll', scroll, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape, true);
      document.removeEventListener('scroll', scroll, true);
      window.removeEventListener('resize', close);
    };
  }, [open, close]);
  useEffect(() => () => {
    cancelClose();
    if (closeCurrentTip === close) closeCurrentTip = undefined;
  }, [cancelClose, close]);
  return <>
    <button ref={trigger} type="button" className="help-tip-trigger" aria-label={label} aria-expanded={open} aria-describedby={open ? id : undefined}
      onPointerEnter={event => { if (event.pointerType !== 'touch') show(); }} onPointerLeave={leave}
      onFocus={show} onBlur={close}
      onClick={event => { event.stopPropagation(); if (pinned.current) close(); else { pinned.current = true; show(); } }}>
      <Info className="h-3.5 w-3.5" aria-hidden="true" />
    </button>
    {open && portalHost && createPortal(<div ref={tip} id={id} role="tooltip" className="help-tip-content" style={position} onPointerEnter={cancelClose} onPointerLeave={leave}>
      {children}
    </div>, portalHost)}
  </>;
}
