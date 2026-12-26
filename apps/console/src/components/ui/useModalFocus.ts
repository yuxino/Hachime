import { useEffect, useEffectEvent, type RefObject } from 'react';

type FocusRef = Readonly<RefObject<HTMLElement | null>>;

interface ModalFocusOptions {
  dialogRef?: FocusRef;
  selector?: string;
  preferInput?: boolean;
  lockScroll?: boolean;
  returnFocusTo?: HTMLElement | null;
  fallbackFocusRef?: FocusRef;
  onEscape?: () => void;
}

const modalSelector = '[aria-modal="true"]';
const focusSelector = 'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex]';

function visible(element: HTMLElement) {
  return !element.closest('[hidden], [inert]') && element.checkVisibility?.({ checkVisibilityCSS: true }) !== false;
}

function focusable(dialog: HTMLElement) {
  return [...dialog.querySelectorAll<HTMLElement>(focusSelector)]
    .filter(element => visible(element) && element.tabIndex >= 0 && !element.matches(':disabled, input[type=hidden]'))
    .sort((a, b) =>
      (a.tabIndex || Infinity) - (b.tabIndex || Infinity) ||
      (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
}

// Dialog overlays are siblings with different z-indexes (and sometimes
// coexist with an editor modal). DOM order alone does not identify the top.
function topModal() {
  let top: HTMLElement | undefined;
  let layer = -Infinity;
  for (const dialog of document.querySelectorAll<HTMLElement>(modalSelector)) {
    if (!visible(dialog)) continue;
    let z = 0;
    for (let node: HTMLElement | null = dialog; node; node = node.parentElement) {
      const value = Number.parseInt(getComputedStyle(node).zIndex, 10);
      if (Number.isFinite(value)) { z = value; break; }
    }
    if (z >= layer) { top = dialog; layer = z; }
  }
  return top;
}

let scrollLocks = 0;
let originalOverflow = '';
function lockBodyScroll() {
  if (scrollLocks++ === 0) {
    originalOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
  }
  return () => {
    if (--scrollLocks === 0) document.body.style.overflow = originalOverflow;
  };
}

export function useModalFocus(key: string, {
  dialogRef, selector, preferInput = true, lockScroll = false,
  returnFocusTo, fallbackFocusRef, onEscape,
}: ModalFocusOptions = {}) {
  const dismiss = useEffectEvent((event: KeyboardEvent) => {
    if (!onEscape) return;
    event.preventDefault();
    event.stopPropagation();
    onEscape();
  });

  const fallback = useEffectEvent(() => fallbackFocusRef?.current);

  useEffect(() => {
    if (!key) return;
    const opener = returnFocusTo ?? document.activeElement as HTMLElement | null;
    const dialog = dialogRef?.current ?? (selector ? document.querySelector<HTMLElement>(selector) : topModal());
    if (!dialog) return;
    const unlock = lockScroll ? lockBodyScroll() : undefined;
    dialog.tabIndex = -1;
    function focusFirst() {
      const elements = focusable(dialog!);
      ((preferInput ? elements.find(element => element.matches('input, textarea')) : undefined) ?? elements[0] ?? dialog)?.focus();
    }
    if (topModal() === dialog) focusFirst();

    function onKey(event: KeyboardEvent) {
      if (event.key !== 'Escape' && event.key !== 'Tab') return;
      if (event.defaultPrevented || topModal() !== dialog) return;
      if (event.key === 'Escape') { dismiss(event); return; }
      const elements = focusable(dialog!);
      const first = elements[0], last = elements.at(-1);
      const outside = !dialog!.contains(document.activeElement);
      if (!first) { event.preventDefault(); dialog!.focus(); }
      else if (event.shiftKey && (document.activeElement === first || outside)) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && (document.activeElement === last || outside)) { event.preventDefault(); first.focus(); }
    }

    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      unlock?.();
      const other = topModal();
      if (other && other !== dialog && other.contains(document.activeElement)) return;
      const target = opener?.isConnected ? opener : fallback();
      if (other && other !== dialog && (!target || !other.contains(target))) {
        (focusable(other)[0] ?? other).focus();
      } else {
        target?.focus();
      }
    };
  }, [key, dialogRef, selector, preferInput, lockScroll, returnFocusTo]);
}
