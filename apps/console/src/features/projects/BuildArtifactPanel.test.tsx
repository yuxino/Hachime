// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReleaseBuild } from '../../types';
import { parseReleaseArtifactManifest, type ReleaseArtifactManifest } from '../../utils/release-artifact-manifest';
import { BuildArtifactPanel } from './BuildArtifactPanel';

const build = { id: 4, project: 'mofu', version: 4, status: 'uploaded', createdAt: '2026-09-01T00:00:00Z' } as ReleaseBuild;
const manifest: ReleaseArtifactManifest = {
  project: 'mofu', version: 4, outputDirectory: 'dist', uploadedAt: '2026-09-01T00:00:00Z',
  files: Array.from({ length: 301 }, (_, index) => ({ path: `assets/${String(index).padStart(3, '0')}.js`, url: `https://mofu-v4.example.com/assets/${index}.js`, kind: index === 300 ? 'worker' : 'javascript' })),
};
const previewBuild = {
  ...build, project: 'sora', previewId: 'bf431bc7150123456789abcd', versionLabel: 'Dawn',
  ossPrefix: 'fe-build/sora/4/', publicUrl: 'https://storage.example/fe-build/sora/4/',
  versionUrl: 'https://pv-bf431bc7150123456789abcd.example.com', buildInfo: { artifactDir: 'dist' },
};

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('BuildArtifactPanel', () => {
  it('keeps storage locations out of the panel even when no manifest is available', () => {
    const { container } = render(<BuildArtifactPanel build={previewBuild} />);
    expect(screen.getByRole('region', { name: 'Dawn 构建产物' })).toBeTruthy();
    expect(screen.getByText('逐项产物清单不可用')).toBeTruthy();
    expect(screen.queryByText('发布位置')).toBeNull();
    expect(container.innerHTML).not.toContain(previewBuild.ossPrefix);
  });

  it('copies the relative asset path without exposing the storage prefix or linking a private preview', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const path = 'assets/4/app.js';
    const files = parseReleaseArtifactManifest({
      project: previewBuild.project, previewId: previewBuild.previewId, files: [path],
    }, previewBuild);
    const { container } = render(<BuildArtifactPanel build={previewBuild} manifest={files} />);
    expect(screen.getByText('dist')).toBeTruthy();
    expect(screen.getByTitle(path)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '复制路径 ' + path }));
    expect(await screen.findByRole('button', { name: '已复制路径 ' + path })).toBeTruthy();
    expect(writeText.mock.calls).toEqual([[path]]);
    expect(screen.queryByRole('link')).toBeNull();
    expect(container.innerHTML).not.toContain(previewBuild.ossPrefix);
  });

  it('browses past 250 files and opens each item at the selected version URL', () => {
    render(<BuildArtifactPanel build={build} manifest={manifest} />);
    expect(within(screen.getByRole('list', { name: 'v4 版本资源' })).getAllByRole('listitem')).toHaveLength(100);
    const pagination = within(screen.getByRole('navigation', { name: '资源分页' }));
    for (let page = 0; page < 3; page += 1) fireEvent.click(pagination.getByRole('button', { name: '下一页' }));
    expect(screen.getByText('显示 301–301 / 301 项')).toBeTruthy();
    expect(screen.getByRole('link', { name: '打开资源 assets/300.js' }).getAttribute('href')).toBe('https://mofu-v4.example.com/assets/300.js');
    expect(pagination.getByRole('button', { name: '下一页' }).hasAttribute('disabled')).toBe(true);
  });

  it('combines type and path filters, sorts, and resets pagination', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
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
