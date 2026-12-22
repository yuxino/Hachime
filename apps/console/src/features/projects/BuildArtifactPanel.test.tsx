// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReleaseBuild } from '../../types';
import type { ReleaseArtifactManifest } from '../../utils/release-artifact-manifest';
import { BuildArtifactPanel } from './BuildArtifactPanel';

const build = { id: 4, project: 'mofu', version: 4, status: 'uploaded', createdAt: '2026-09-01T00:00:00Z' } as ReleaseBuild;
const manifest: ReleaseArtifactManifest = {
  project: 'mofu', version: 4, outputDirectory: 'dist', uploadedAt: '2026-09-01T00:00:00Z',
  files: Array.from({ length: 301 }, (_, index) => ({ path: `assets/${String(index).padStart(3, '0')}.js`, url: `https://mofu-v4.example.com/assets/${index}.js`, kind: index === 300 ? 'worker' : 'javascript' })),
};
afterEach(cleanup);

describe('BuildArtifactPanel', () => {
  it('browses past 250 files and opens each item at the selected version URL', () => {
    render(<BuildArtifactPanel build={build} manifest={manifest} />);
    expect(within(screen.getByRole('list', { name: 'v4 版本资源' })).getAllByRole('listitem')).toHaveLength(100);
    for (let page = 0; page < 3; page += 1) fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    expect(screen.getByText('显示 301–301 / 301 项')).toBeTruthy();
    expect(screen.getByRole('link', { name: '打开资源 assets/300.js' }).getAttribute('href')).toBe('https://mofu-v4.example.com/assets/300.js');
    expect(screen.getByRole('button', { name: '下一页' }).hasAttribute('disabled')).toBe(true);
  });

  it('combines type and path filters, sorts, and resets pagination', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    render(<BuildArtifactPanel build={build} manifest={manifest} />);
    fireEvent.change(screen.getByRole('combobox', { name: '筛选资源类型' }), { target: { value: 'worker' } });
    expect(screen.getByText('显示 1–1 / 1 项')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '复制路径 assets/300.js' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('assets/300.js'));
    expect(await screen.findByRole('button', { name: '已复制路径 assets/300.js' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '清空筛选' }));
    fireEvent.change(screen.getByRole('combobox', { name: '资源排序' }), { target: { value: 'path-desc' } });
    expect(within(screen.getByRole('list', { name: 'v4 版本资源' })).getAllByRole('listitem')[0].textContent).toContain('assets/300.js');
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '299' } });
    expect(screen.getByText('显示 1–1 / 1 项')).toBeTruthy();
  });

  it('distinguishes an empty manifest from a search with no matches', () => {
    render(<BuildArtifactPanel build={build} manifest={{ ...manifest, files: [] }} />);
    expect(screen.getByText('产物清单为空')).toBeTruthy();
    expect(screen.queryByText('没有匹配的资源')).toBeNull();
  });
});
