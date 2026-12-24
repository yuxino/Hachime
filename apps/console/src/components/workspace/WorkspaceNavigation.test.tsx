// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceNavigation } from './WorkspaceNavigation';

afterEach(cleanup);
function setup() {
  const onNavigate = vi.fn();
  render(<WorkspaceNavigation active="analytics" projects={[{ project: 'atlas-web', displayName: 'Atlas' }]} domain="example.cn" mobileVisible onNavigate={onNavigate} />);
  return onNavigate;
}
describe('workspace navigation', () => {
  it('searches projects by keyboard and delegates navigation to the unsaved-work guard', () => {
    const navigate = setup();
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const input = screen.getByRole('combobox');
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: 'atlas' } });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(navigate).toHaveBeenCalledWith('/projects/atlas-web', '打开Atlas');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.body.style.overflow).toBe('');
  });
  it('restores focus and scroll on Escape and handles empty search results', () => {
    const navigate = setup();
    const opener = screen.getByRole('button', { name: '搜索工作区' });
    opener.focus(); fireEvent.click(opener);
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'no-matching-project' } });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(navigate).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(document.activeElement).toBe(opener);
    expect(document.body.style.overflow).toBe('');
  });
  it('does not steal the editor shortcut or open over another modal', () => {
    setup();
    const editor = document.createElement('input');
    editor.className = 'monaco-editor'; document.body.append(editor);
    fireEvent.keyDown(editor, { key: 'k', metaKey: true });
    expect(screen.queryByRole('dialog')).toBeNull(); editor.remove();
    const modal = document.createElement('div');
    modal.setAttribute('aria-modal', 'true'); document.body.append(modal);
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    expect(screen.queryByRole('dialog')).toBeNull(); modal.remove();
  });
  it('returns focus to the original opener when the shortcut closes the palette', () => {
    setup();
    const opener = screen.getByRole('button', { name: '搜索工作区' });
    opener.focus();
    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'k', metaKey: true });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });
  it('falls back to monogram initial when an offline site icon fails to load', () => {
    render(
      <WorkspaceNavigation
        active="projects"
        projects={[{
          project: 'satori-web',
          displayName: 'Satori 官网',
          currentVersion: 23,
          iconUrl: 'https://satori.example.cn/favicon.ico',
          domainCount: 1,
          enabledDomainCount: 0,
        }]}
        domain="example.cn"
        mobileVisible
        onNavigate={vi.fn()}
      />,
    );
    const shortcut = screen.getByRole('button', { name: '快捷打开 Satori 官网' });
    const img = shortcut.querySelector('img');
    expect(img).not.toBeNull();
    fireEvent.error(img!);
    expect(shortcut.querySelector('img')).toBeNull();
    expect(shortcut.textContent).toContain('S');
    expect(shortcut.textContent).toContain('已下线');
  });
});

it('can lock the workspace from quick jump on narrow screens', () => {
  const lock = vi.fn();
  render(<WorkspaceNavigation active="projects" projects={[]} domain="" mobileVisible onNavigate={vi.fn()} onLock={lock} />);
  fireEvent.click(screen.getByRole('button', { name: '搜索工作区' }));
  fireEvent.click(screen.getByRole('button', { name: '锁定当前会话' }));
  expect(lock).toHaveBeenCalledOnce();
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('does not steal keyboard input from a native publish dialog or the input method editor', () => {
  const navigate = setup();
  const modal = document.createElement('dialog');
  modal.open = true;
  document.body.append(modal);
  fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
  expect(screen.queryByRole('combobox')).toBeNull();
  modal.remove();
  fireEvent.click(screen.getByRole('button', { name: '搜索工作区' }));
  const input = screen.getByRole('combobox');
  fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
  expect(navigate).not.toHaveBeenCalled();
  expect(screen.getByRole('combobox')).toBe(input);
});
