// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectOverview } from '../../types';
import { ProjectListPage } from './ProjectListPage';

afterEach(() => cleanup());

function overview(overrides: Partial<ProjectOverview> = {}): ProjectOverview {
  return {
    project: 'mofu', displayName: 'Hachime', description: null, routingMode: 'history', indexFile: 'index.html', accessPolicy: 'public',
    liveDomain: 'old-label.example.com', liveUrl: 'https://hachime.example.com:8443/', iconUrl: null,
    currentVersion: 4, currentVersionDomain: 'mofu-v4.example.com', currentVersionUrl: 'https://mofu-v4.example.com/', currentStatus: 'active',
    latestAvailableVersion: 8, latestAvailableUrl: 'https://mofu-v8.example.com/', lastBuildVersion: 9, lastBuildStatus: 'failed', lastBuildAt: null,
    ...overrides,
  };
}

function show(project: ProjectOverview, repositoryUrl: string | null = null) {
  const onOpen = vi.fn();
  render(<ProjectListPage projects={[project]} counts={{ all: 1, healthy: 0, attention: 1 }} query="" filter="all" sort="recent" page={1} totalPages={1} matchedCount={1} error={null} pendingProjects={null} hasPendingProjects={false} pinned={[]} onQueryChange={vi.fn()} onFilterChange={vi.fn()} onSortChange={vi.fn()} onPageChange={vi.fn()} onTogglePin={vi.fn()} onOpen={onOpen} onAnalytics={vi.fn()} onAllAnalytics={vi.fn()} onRetry={vi.fn()} onCreate={vi.fn()} repositoryUrl={() => repositoryUrl} renderAvatar={() => null} />);
  return { onOpen };
}

describe('project list site links', () => {
  it('keeps tags and commit labels distinct from numeric versions and private preview IDs', () => {
    show(overview({
      currentVersionLabel: 'v2.5.0', latestAvailableLabel: '02eeadac', lastBuildLabel: 'test-release',
      rolloutEnabled: true, rolloutCandidateVersion: 6, rolloutCandidateLabel: 'v2.6.0-rc',
      latestAvailableUrl: 'https://pv-abcdef123456abcdef123456.example.org/',
    }));
    expect(screen.getByText('v2.5.0')).toBeTruthy();
    expect(screen.getByRole('button', { name: '打开 Hachime · 02eeadac（新标签页）' })).toBeTruthy();
    expect(screen.getByText('灰度 v2.6.0-rc')).toBeTruthy();
    expect(screen.getByText('test-release 构建失败 · 线上仍为 v2.5.0')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/v4|v8|v9/);
  });
  it('never links directly to private versions or a separate environment in either layout', () => {
    localStorage.clear();
    show(overview({
      project: 'sora-stg', isEnvironment: true, displayName: 'Sora',
      recentAnalytics: { days: 7, pageViews: 19, uniqueVisitors: 4, errorCount: 0, daily: [19, 0, 0, 0, 0, 0, 0] },
      liveUrl: 'https://sora-stg.example.org/',
      latestAvailableUrl: 'https://pv-1234567890abcdef12345678.example.org/',
    }));
    for (const layout of ['网格视图', '列表视图']) {
      fireEvent.click(screen.getByRole('button', { name: layout }));
      expect(screen.queryByRole('link')).toBeNull();
      expect(screen.getByRole('button', { name: /预览环境.*Sora/ })).toBeTruthy();
      expect(screen.getByRole('button', { name: /Sora · v8/ })).toBeTruthy();
      expect(screen.queryByText('公开访问')).toBeNull();
      expect(screen.queryByRole('button', { name: /查看 Sora 的统计|19 浏览/ })).toBeNull();
    }
    localStorage.clear();
  });

  it('identifies GitLab releases without guessing a GitHub repository', () => {
    show(overview({ deploySource: 'gitlab' }), 'https://github.com/example/mofu');
    expect(screen.getByText('GitLab')).toBeTruthy();
    expect(screen.queryByRole('link', { name: /GitHub/ })).toBeNull();
  });

  it('opens the live domain and newest completed candidate as separate destinations without entering the workspace', () => {
    const { onOpen } = show(overview());
    const live = screen.getByRole('link', { name: '打开线上域名：Hachime（新标签页）' });
    const latest = screen.getByRole('link', { name: '打开 Hachime · v8（新标签页）' });
    expect(live.getAttribute('href')).toBe('https://hachime.example.com:8443/');
    expect(live.textContent).toContain('hachime.example.com:8443');
    expect(live.textContent).not.toContain('old-label.example.com');
    expect(latest.getAttribute('href')).toBe('https://mofu-v8.example.com/');
    expect(latest.textContent).toBe('');
    expect(latest.getAttribute('title')).toContain('打开 Hachime · v8（新标签页）');
    expect(latest.closest('.mofu-project-actions')?.lastElementChild).toBe(latest);
    expect(live.closest('.mofu-project-production')?.querySelectorAll('a')).toHaveLength(1);
    expect(screen.queryByText(/打开最新版|打开线上版/)).toBeNull();
    for (const link of [live, latest]) {
      expect(link.getAttribute('target')).toBe('_blank');
      expect(link.getAttribute('rel')).toContain('noopener');
      expect(link.closest('button')).toBeNull();
      fireEvent.click(link);
    }
    // Keep live-site attribution without exposing the console's admin route/query.
    expect(live.getAttribute('rel')).toBe('noopener');
    expect(live.getAttribute('referrerpolicy')).toBe('strict-origin');
    expect(latest.getAttribute('rel')).toContain('noreferrer');
    expect(latest.getAttribute('referrerpolicy')).toBeNull();
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '打开项目 Hachime' }));
    expect(onOpen).toHaveBeenCalledExactlyOnceWith('mofu');
  });

  it('opens a first ready candidate without making a never-published live domain clickable', () => {
    show(overview({ currentVersion: null, currentStatus: null, currentVersionUrl: null }));
    expect(screen.queryByRole('link', { name: /打开线上域名/ })).toBeNull();
    expect(screen.getByRole('link', { name: '打开 Hachime · v8（新标签页）' }).getAttribute('href')).toBe('https://mofu-v8.example.com/');
  });

  it('does not fabricate site links for an unpublished project with no available version', () => {
    show(overview({ currentVersion: null, currentStatus: null, currentVersionUrl: null, latestAvailableVersion: null, latestAvailableUrl: null }));
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByRole('button', { name: '打开项目 Hachime' })).toBeTruthy();
  });

  it('does not render unsafe live or version addresses and does not silently fall back to an older version', () => {
    show(overview({ liveUrl: 'javascript:alert(1)', latestAvailableUrl: 'https://user:pass@mofu-v8.example.com/' }));
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.queryByRole('link', { name: /打开 .+ · v\d+（新标签页）/ })).toBeNull();
  });

  it('keeps the website arrow at the right edge and gives the repository a distinct branch icon', () => {
    show(overview({ project: 'lumen', displayName: 'Lumen' }), 'https://github.com/example/lumen');
    const open = screen.getByRole('link', { name: '打开 Lumen · v8（新标签页）' });
    const repository = screen.getByRole('link', { name: '打开 Lumen 的 GitHub 仓库' });
    expect(repository.getAttribute('href')).toBe('https://github.com/example/lumen');
    expect(repository.getAttribute('rel')).toBe('noopener noreferrer');
    expect(repository.getAttribute('referrerpolicy')).toBeNull();
    expect(repository.querySelector('.lucide-git-branch')).toBeTruthy();
    expect(open.querySelector('.lucide-arrow-up-right')).toBeTruthy();
    expect(open.parentElement?.lastElementChild).toBe(open);
    expect(open.parentElement?.children).toHaveLength(5);
    expect(screen.getByRole('button', { name: '进入 Lumen 发布工作台' })).toBeTruthy();
  });

  it('clearly distinguishes offline projects and hides single-page pagination', () => {
    show(overview({ project: 'satori-web', displayName: 'Satori', accessPolicy: 'offline', currentVersion: 2, lastBuildStatus: 'active' }));
    expect(screen.getByText('已下线 · v2')).toBeTruthy();
    expect(screen.getByText('已下线 · 暂停对外访问')).toBeTruthy();
    expect(screen.queryByRole('link', { name: /打开线上域名/ })).toBeNull();
    expect(screen.queryByRole('navigation', { name: '项目分页' })).toBeNull();
  });
});

it('keeps live links and candidate previews available in grid view and remembers the preference', () => {
  localStorage.clear();
  show(overview());
  fireEvent.click(screen.getByRole('button', { name: '网格视图' }));
  expect(screen.getByRole('link', { name: /打开线上域名/ })).toHaveProperty('href', 'https://hachime.example.com:8443/');
  expect(screen.getByRole('link', { name: /打开 Hachime · v8/ })).toHaveProperty('href', 'https://mofu-v8.example.com/');
  cleanup();
  show(overview());
  expect(screen.getByRole('button', { name: '网格视图' }).getAttribute('aria-pressed')).toBe('true');
  localStorage.clear();
});

it('marks unavailable analytics separately from measured zeroes in the project list', () => {
  const fields = { days: 7, pageViews: 11, daily: [1, 0, 2, 3, 1, 4, 0] };
  show(overview({ project: 'sora', displayName: 'Sora', recentAnalytics: { ...fields, uniqueVisitors: null, errorCount: null } }));
  expect(screen.getByText('异常数据不可用')).toBeTruthy();
  expect(screen.getByTitle(/UV 暂不可用.*异常数据不可用/)).toBeTruthy();
  cleanup();
  show(overview({ project: 'sora', displayName: 'Sora', recentAnalytics: { ...fields, uniqueVisitors: 4, errorCount: 0 } }));
  expect(screen.queryByText('异常数据不可用')).toBeNull();
  expect(screen.getByTitle(/4 UV.*0 次异常/)).toBeTruthy();
});

it('takes a first-time visitor directly to the folder upload workflow', () => {
  const onCreate = vi.fn();
  render(<ProjectListPage projects={[]} counts={{ all: 0, healthy: 0, attention: 0 }} query="" filter="all" sort="recent" page={1} totalPages={1} matchedCount={0} error={null} pendingProjects={null} hasPendingProjects={false} pinned={[]} onQueryChange={vi.fn()} onFilterChange={vi.fn()} onSortChange={vi.fn()} onPageChange={vi.fn()} onTogglePin={vi.fn()} onOpen={vi.fn()} onAnalytics={vi.fn()} onAllAnalytics={vi.fn()} onRetry={vi.fn()} onCreate={onCreate} repositoryUrl={() => null} renderAvatar={() => null} />);
  expect(screen.getByRole('heading', { name: '发布第一个站点' })).toBeTruthy();
  expect(document.body.textContent).toMatch(/index\.html/);
  expect(document.body.textContent).toContain('发布密钥');
  fireEvent.click(screen.getByRole('button', { name: '上传构建目录' }));
  expect(onCreate).toHaveBeenCalledOnce();
});

it('does not infer public access or private environments from names', () => {
  show(overview({ project: 'demo-stg', displayName: null, accessPolicy: 'public', isEnvironment: false }));
  expect(screen.getByText('无需口令')).toBeTruthy();
  expect(screen.queryByText('公开访问')).toBeNull();
  expect(screen.queryByText('私密环境')).toBeNull();
});

it.each([[true, 9, 'Dawn 尚未全量'], [false, 9, 'Dawn 待发布'], [true, 6, 'Dawn 待发布']] as const)(
  'reports the newest upload separately from the active canary (%s, %s)', (rolloutEnabled, rolloutCandidateVersion, note) => {
    show(overview({
      project: 'sora', rolloutEnabled, rolloutCandidateVersion,
      rolloutCandidateLabel: rolloutCandidateVersion === 9 ? 'Dawn' : 'Mist',
      lastBuildStatus: 'uploaded', lastBuildVersion: 9, lastBuildLabel: 'Dawn', lastBuildActivatedAt: null,
    }));
    expect(screen.getByText(note)).toBeTruthy();
  },
);
