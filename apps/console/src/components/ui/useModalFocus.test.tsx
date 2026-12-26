// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useRef, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfirmDialog } from './ConfirmDialog';
import { useModalFocus } from './useModalFocus';

function Layer({ name, open, busy = false, zIndex, onCancel, children }: {
  name: string; open: boolean; busy?: boolean; zIndex: number;
  onCancel: () => void; children?: React.ReactNode;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useModalFocus(open ? name : '', {
    dialogRef, lockScroll: true,
    onEscape: () => { if (!busy) onCancel(); },
  });
  if (!open) return null;
  return <div style={{ position: 'fixed', zIndex }}>
    <div ref={dialogRef} aria-modal="true" role="dialog" aria-label={name}>
      <input aria-label={name + ' input'} readOnly={busy} />
      <button disabled={busy}>Close {name}</button>
      {children}
      <button disabled={busy}>Apply {name}</button>
    </div>
  </div>;
}

afterEach(() => {
  cleanup();
  document.body.style.overflow = '';
});

describe('shared modal keyboard lifecycle', () => {
  it('focuses on open, keeps the typed value and focus while busy, and disables Escape', () => {
    const cancel = vi.fn();
    const { rerender } = render(<Layer name="Publish" open zIndex={60} onCancel={cancel} />);
    const input = screen.getByRole('textbox', { name: 'Publish input' });
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: 'v25' } });
    rerender(<Layer name="Publish" open busy zIndex={60} onCancel={cancel} />);
    expect(document.activeElement).toBe(input);
    expect(input).toHaveProperty('value', 'v25');
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(cancel).not.toHaveBeenCalled();
    rerender(<Layer name="Publish" open zIndex={60} onCancel={cancel} />);
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('only traps/dismisses the higher layer, irrespective of DOM order; unlocks last', () => {
    const lowerCancel = vi.fn(), upperCancel = vi.fn();
    document.body.style.overflow = 'scroll';
    const layers = (lower: boolean, upper: boolean) => <>
      <Layer name="Higher" open={upper} zIndex={80} onCancel={upperCancel} />
      <Layer name="Lower" open={lower} zIndex={60} onCancel={lowerCancel} />
    </>;
    const { rerender, unmount } = render(layers(true, true));
    const upper = screen.getByRole('dialog', { name: 'Higher' });
    const first = within(upper).getByRole('textbox'), last = within(upper).getByRole('button', { name: 'Apply Higher' });
    expect(document.activeElement).toBe(first);
    expect(document.body.style.overflow).toBe('hidden');
    fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: 'Escape' });
    expect(upperCancel).toHaveBeenCalledOnce();
    expect(lowerCancel).not.toHaveBeenCalled();
    // Underlying dialog unmounting must neither steal focus nor unlock scroll.
    rerender(layers(false, true));
    expect(document.activeElement).toBe(first);
    expect(document.body.style.overflow).toBe('hidden');
    unmount();
    expect(document.body.style.overflow).toBe('scroll');
  });

  it('shared confirmation restores its underlying trigger and does not dismiss the editor', () => {
    const lowerCancel = vi.fn();
    function Example() {
      const [open, setOpen] = useState(false);
      return <Layer name="Editor" open zIndex={60} onCancel={lowerCancel}>
        <button onClick={() => setOpen(true)}>Show confirmation</button>
        <ConfirmDialog open={open} title="Confirm" description="Proceed?" onCancel={() => setOpen(false)} onConfirm={() => setOpen(false)} />
      </Layer>;
    }
    // No CSS in jsdom, so assign the real overlay z-index directly.
    render(<Example />);
    const opener = screen.getByRole('button', { name: 'Show confirmation' });
    opener.focus();
    fireEvent.click(opener);
    const confirm = screen.getByRole('alertdialog');
    confirm.parentElement!.style.zIndex = '95';
    fireEvent.keyDown(confirm, { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(lowerCancel).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(opener);
  });
});
