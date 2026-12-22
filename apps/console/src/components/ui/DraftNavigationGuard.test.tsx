// @vitest-environment jsdom

import { useState, type RefObject } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DraftNavigationGuard } from './DraftNavigationGuard';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function Editor({ onDiscard, allowedPathRef }: { onDiscard: () => void; allowedPathRef?: RefObject<string | null> }) {
  const [draft, setDraft] = useState('');
  const location = useLocation();
  const navigate = useNavigate();
  return <>
    <DraftNavigationGuard dirty={!!draft} allowedPathRef={allowedPathRef} onDiscard={() => { onDiscard(); setDraft(''); }} />
    <output aria-label="当前位置">{location.pathname}{location.search}</output>
    <label>草稿<input value={draft} onChange={event => setDraft(event.target.value)} /></label>
    <button onClick={() => navigate(-1)}>浏览器后退</button>
    <button onClick={() => navigate('/projects')}>项目列表</button>
    <button onClick={() => navigate('?panel=preview')}>切换预览</button>
    <button onClick={() => setDraft('')}>完成保存</button>
  </>;
}

function mount(allowedPathRef?: RefObject<string | null>) {
  const onDiscard = vi.fn();
  const router = createMemoryRouter([{ path: '*', element: <Editor onDiscard={onDiscard} allowedPathRef={allowedPathRef} /> }], {
    initialEntries: ['/projects', '/projects/mofu/settings/runtime'], initialIndex: 1,
  });
  render(<RouterProvider router={router} />);
  fireEvent.change(screen.getByRole('textbox', { name: '草稿' }), { target: { value: '尚未保存的设置' } });
  return { router, onDiscard };
}

describe('DraftNavigationGuard with a data router', () => {
  it('cancels a real history POP without losing the draft, then discards and continues the same POP', async () => {
    const { router, onDiscard } = mount();
    const back = screen.getByRole('button', { name: '浏览器后退' });
    back.focus();
    fireEvent.click(back);
    const dialog = await screen.findByRole('alertdialog', { name: '还有未保存的修改' });
    expect(router.state.location.pathname).toBe('/projects/mofu/settings/runtime');
    const cancel = within(dialog).getByRole('button', { name: '继续编辑' });
    const discard = within(dialog).getByRole('button', { name: '丢弃并离开' });
    expect(document.activeElement).toBe(cancel);
    fireEvent.keyDown(cancel, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(discard);
    fireEvent.keyDown(discard, { key: 'Tab' });
    expect(document.activeElement).toBe(cancel);
    fireEvent.click(cancel);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(document.activeElement).toBe(back);
    expect((screen.getByRole('textbox', { name: '草稿' }) as HTMLInputElement).value).toBe('尚未保存的设置');
    expect(onDiscard).not.toHaveBeenCalled();

    fireEvent.click(back);
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '丢弃并离开' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/projects'));
    expect(onDiscard).toHaveBeenCalledOnce();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await act(async () => { await router.navigate(1); });
    expect(router.state.location.pathname).toBe('/projects/mofu/settings/runtime');
    expect((screen.getByRole('textbox', { name: '草稿' }) as HTMLInputElement).value).toBe('');
  });

  it('keeps same-page query changes available and treats Escape as continuing to edit', async () => {
    const { router, onDiscard } = mount();
    fireEvent.click(screen.getByRole('button', { name: '切换预览' }));
    await waitFor(() => expect(router.state.location.search).toBe('?panel=preview'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '项目列表' }));
    fireEvent.keyDown(await screen.findByRole('alertdialog'), { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(router.state.location.pathname).toBe('/projects/mofu/settings/runtime');
    expect(router.state.location.search).toBe('?panel=preview');
    expect(onDiscard).not.toHaveBeenCalled();
  });

  it('consumes a save navigation allowance exactly once without permitting the next dirty departure', async () => {
    const allowedPathRef = { current: '/projects' as string | null };
    const { router, onDiscard } = mount(allowedPathRef);
    fireEvent.click(screen.getByRole('button', { name: '项目列表' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/projects'));
    expect(allowedPathRef.current).toBeNull();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(onDiscard).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '完成保存' }));
    await act(async () => { await router.navigate(-1); });
    fireEvent.change(screen.getByRole('textbox', { name: '草稿' }), { target: { value: '下一次修改' } });
    fireEvent.click(screen.getByRole('button', { name: '项目列表' }));
    expect(await screen.findByRole('alertdialog')).toBeTruthy();
    expect(router.state.location.pathname).toBe('/projects/mofu/settings/runtime');
  });

  it('only asks the browser to confirm unload while a draft is dirty', () => {
    mount();
    const dirtyUnload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(dirtyUnload);
    expect(dirtyUnload.defaultPrevented).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '完成保存' }));
    const savedUnload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(savedUnload);
    expect(savedUnload.defaultPrevented).toBe(false);
  });
});
