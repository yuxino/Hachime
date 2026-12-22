// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HelpTip } from './HelpTip';

afterEach(() => { cleanup(); vi.useRealTimers(); });
describe('compact contextual help', () => {
  it('keeps help hidden until hover and lets the pointer move into it to read', () => {
    vi.useFakeTimers();
    render(<HelpTip label="UV 说明">各项 UV 不能相加。</HelpTip>);
    const button = screen.getByRole('button', { name: 'UV 说明' });
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.pointerEnter(button, { pointerType: 'mouse' });
    expect(screen.getByRole('tooltip').textContent).toBe('各项 UV 不能相加。');
    fireEvent.pointerLeave(button);
    fireEvent.pointerEnter(screen.getByRole('tooltip'));
    act(() => vi.advanceTimersByTime(200));
    expect(screen.getByRole('tooltip')).toBeTruthy();
    fireEvent.pointerLeave(screen.getByRole('tooltip'));
    act(() => vi.advanceTimersByTime(200));
    expect(screen.queryByRole('tooltip')).toBeNull();
  });
  it('supports keyboard focus and Escape without dismissing the surrounding dialog', () => {
    const parentKey = vi.fn();
    render(<dialog open onKeyDown={parentKey}><HelpTip label="定位说明">地区来自 IP。</HelpTip></dialog>);
    const button = screen.getByRole('button', { name: '定位说明' });
    act(() => button.focus());
    const tip = screen.getByRole('tooltip');
    expect(tip.closest('dialog')).toBe(screen.getByRole('dialog'));
    expect(button.getAttribute('aria-describedby')).toBe(tip.id);
    fireEvent.keyDown(button, { key: 'Escape' });
    expect(screen.queryByRole('tooltip')).toBeNull();
    expect(parentKey).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(button);
    fireEvent.keyDown(button, { key: 'Escape' });
    expect(parentKey).toHaveBeenCalledOnce();
  });
  it('opens on the first touch click even after focus and closes on a second click or outside tap', () => {
    render(<><HelpTip label="采集说明">按浏览器 ID 关联。</HelpTip><button>其他操作</button></>);
    const button = screen.getByRole('button', { name: '采集说明' });
    act(() => button.focus());
    fireEvent.click(button);
    expect(screen.getByRole('tooltip')).toBeTruthy();
    fireEvent.click(button);
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.click(button);
    fireEvent.pointerDown(screen.getByRole('button', { name: '其他操作' }));
    expect(screen.queryByRole('tooltip')).toBeNull();
  });
  it('shows one topic at a time and dismisses help when the page scrolls', () => {
    render(<><HelpTip label="甲说明">甲内容</HelpTip><HelpTip label="乙说明">乙内容</HelpTip></>);
    fireEvent.click(screen.getByRole('button', { name: '甲说明' }));
    fireEvent.pointerEnter(screen.getByRole('button', { name: '乙说明' }), { pointerType: 'mouse' });
    expect(screen.getAllByRole('tooltip')).toHaveLength(1);
    expect(screen.getByRole('tooltip').textContent).toBe('乙内容');
    fireEvent.scroll(document);
    expect(screen.queryByRole('tooltip')).toBeNull();
  });
});
