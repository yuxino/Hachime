import { useEffect } from 'react';

export function useModalFocus(key: string) {
  useEffect(() => {
    if (!key) return;
    const opener = document.activeElement as HTMLElement | null;
    const dialog = [...document.querySelectorAll<HTMLElement>('[aria-modal="true"]')].at(-1);
    if (!dialog) return;
    const getFocusable = () => [...dialog.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex="0"]')].filter(element => !element.closest('[hidden]'));
    dialog.tabIndex = -1;
    (getFocusable().find(element => element.matches('input, textarea')) || getFocusable()[0] || dialog).focus();
    function onKey(event: KeyboardEvent) {
      if (event.key !== 'Tab') return;
      const elements = getFocusable();
      const first = elements[0], last = elements.at(-1);
      if (!elements.length) { event.preventDefault(); dialog?.focus(); }
      else if (event.shiftKey && (document.activeElement === first || !dialog?.contains(document.activeElement))) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && (document.activeElement === last || !dialog?.contains(document.activeElement))) { event.preventDefault(); first?.focus(); }
    }
    dialog.addEventListener('keydown', onKey);
    return () => { dialog.removeEventListener('keydown', onKey); if (opener?.isConnected) opener.focus(); };
  }, [key]);
}
