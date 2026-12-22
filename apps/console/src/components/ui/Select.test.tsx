// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Select } from './Select';
afterEach(cleanup);
function setup(searchable = false) {
  const change = vi.fn();
  render(<><Select aria-label="筛选项目" value="a" onValueChange={change} searchable={searchable}><option value="a">博客</option><option value="disabled" disabled>不可用</option><option value="b">Lumen</option></Select><button>外部</button></>);
  const trigger = screen.getByRole('combobox', { name: '筛选项目' });
  return { change, trigger };
}
describe('Select', () => {
  it.each([
    { isComposing: true },
    { keyCode: 229 },
  ])('leaves IME candidate navigation and confirmation to the input method (%j)', composition => {
    const { change, trigger } = setup(true);
    fireEvent.click(trigger);
    const input = screen.getByRole('combobox', { name: '搜索筛选项目' });
    const activeOption = input.getAttribute('aria-activedescendant');

    for (const key of ['ArrowDown', 'ArrowUp', 'Enter', 'Escape']) {
      const event = new KeyboardEvent('keydown', { key, ...composition, bubbles: true, cancelable: true });
      fireEvent(input, event);
      expect(event.defaultPrevented).toBe(false);
      expect(screen.queryByRole('listbox')).not.toBeNull();
      expect(input.getAttribute('aria-activedescendant')).toBe(activeOption);
      expect(change).not.toHaveBeenCalled();
    }

    fireEvent.change(input, { target: { value: '博客' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(change).toHaveBeenCalledWith('a');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('opens with keyboard, skips disabled options, selects and restores focus', () => {
    const { change, trigger } = setup();
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    const list = screen.getByRole('listbox');
    fireEvent.keyDown(list, { key: 'ArrowDown' });
    fireEvent.keyDown(list, { key: 'Enter' });
    expect(change).toHaveBeenCalledWith('b');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
  it('searches labels and values, handles no results, and cancels without changing', () => {
    const { change, trigger } = setup(true);
    fireEvent.click(trigger);
    const input = screen.getByRole('combobox', { name: '搜索筛选项目' });
    fireEvent.change(input, { target: { value: 'lumen' } });
    expect(screen.getAllByRole('option')).toHaveLength(1);
    fireEvent.change(input, { target: { value: 'missing' } });
    expect(screen.getByRole('status').textContent).toBe('没有匹配的项目');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(change).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
  it('portals the list to the body so clipping ancestors cannot hide it', () => {
    const { trigger } = setup();
    fireEvent.click(trigger);
    const list = screen.getByRole('listbox');
    expect(list.closest('.mofu-select')).toBeNull();
    expect(list.closest('.mofu-select-popover')?.parentElement).toBe(document.body);
    // Pointer presses on the portaled list still count as inside the control.
    fireEvent.pointerDown(screen.getByRole('option', { name: 'Lumen' }));
    expect(screen.queryByRole('listbox')).not.toBeNull();
  });
  it('ignores disabled choices and dismisses on outside pointer or focus', () => {
    const { change, trigger } = setup();
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('option', { name: '不可用' }));
    expect(change).not.toHaveBeenCalled();
    fireEvent.pointerDown(screen.getByText('外部'));
    expect(screen.queryByRole('listbox')).toBeNull();
    fireEvent.click(trigger);
    fireEvent.blur(screen.getByRole('listbox'), { relatedTarget: screen.getByText('外部') });
    expect(screen.queryByRole('listbox')).toBeNull();
  });
});
