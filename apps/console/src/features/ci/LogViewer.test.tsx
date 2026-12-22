// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LogViewer } from './LogViewer';
import { numberLogLines } from './ci-log';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('LogViewer', () => {
  it('pauses on upward scrolling, preserves the reading position, and resumes explicitly', () => {
    const { rerender } = render(<LogViewer lines={numberLogLines('one\ntwo\nthree')} active label="Build" />);
    const viewport = screen.getByRole('region', { name: 'Build 日志滚动区域' });
    Object.defineProperties(viewport, { scrollHeight: { configurable: true, value: 1000 }, clientHeight: { configurable: true, value: 100 } });
    viewport.scrollTop = 50;
    fireEvent.scroll(viewport);
    expect(screen.getByRole('button', { name: '恢复跟随最新' }).getAttribute('aria-pressed')).toBe('false');
    rerender(<LogViewer lines={numberLogLines('one\ntwo\nthree\nfour')} active label="Build" />);
    expect(viewport.scrollTop).toBe(50);
    fireEvent.click(screen.getByRole('button', { name: '有新日志，恢复跟随' }));
    expect(viewport.scrollTop).toBe(1000);
    expect(screen.getByRole('button', { name: '正在跟随最新' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('searches all loaded lines, including content before the default 4000-line window', () => {
    const lines = Array.from({ length: 4005 }, (_, index) => ({ number: index + 1, text: index === 0 || index === 4004 ? `error ${index}` : `output ${index}` }));
    const { container } = render(<LogViewer lines={lines} active={false} label="Build" />);
    expect(screen.queryByText('error 0')).toBeNull();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'error' } });
    expect(screen.getByText('1 / 2 行命中')).toBeTruthy();
    expect(container.querySelector('[aria-current="true"]')?.textContent).toContain('error 0');
    fireEvent.click(screen.getByRole('button', { name: '下一个日志匹配' }));
    expect(container.querySelector('[aria-current="true"]')?.textContent).toContain('error 4004');
    fireEvent.click(screen.getByRole('button', { name: '下一个日志匹配' }));
    expect(screen.getByText('1 / 2 行命中')).toBeTruthy();
  });

  it('reports clipboard failure without claiming success', async () => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) } });
    render(<LogViewer lines={numberLogLines('build output')} active={false} label="Build" />);
    fireEvent.click(screen.getByRole('button', { name: '复制当前已加载日志或所选文本' }));
    await waitFor(() => expect(screen.getByText('复制失败，可选择日志文本手动复制。')).toBeTruthy());
  });
});
