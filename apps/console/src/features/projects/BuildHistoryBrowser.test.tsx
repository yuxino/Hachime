// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getReleaseBuildPage } from '../../utils/api';
import type { ReleaseBuild } from '../../types';
import { BuildHistoryBrowser } from './BuildHistoryBrowser';

vi.mock('../../utils/api', () => ({ getReleaseBuildPage: vi.fn() }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });
const builds = Array.from({ length: 120 }, (_, index) => ({ id: 120 - index, project: 'mofu', version: 120 - index, status: 'uploaded', createdAt: '2026-09-01T00:00:00Z' } as ReleaseBuild));

function renderHistory(onSelectVersion = vi.fn()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  render(<QueryClientProvider client={client}><BuildHistoryBrowser project="mofu" selectedVersion={120} currentVersion={2} onSelectVersion={onSelectVersion} onClose={vi.fn()} formatTimestamp={() => '09-01'} /></QueryClientProvider>);
  return onSelectVersion;
}

describe('BuildHistoryBrowser', () => {
  it('keeps repeated release tags distinct and selects the right public route outside recent builds', async () => {
    const first = 'abcdef0123456789abcdef01';
    const second = 'fedcba9876543210fedcba98';
    const items = [first, second].map((previewId, i) => ({ ...builds[i], previewId, versionLabel: 'release-2026.4' }));
    vi.mocked(getReleaseBuildPage).mockResolvedValue({ items, hasMore: false, nextCursor: null });
    const onSelectVersion = renderHistory();
    const rows = await screen.findAllByRole('button', { name: /release-2026.4/ });
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain(first.slice(0, 10));
    expect(rows[1].textContent).toContain(second.slice(0, 10));
    fireEvent.click(rows[1]);
    expect(onSelectVersion).toHaveBeenCalledWith(119, second);
  });
  it('loads all 120 historical versions and selects an exact version outside recent builds', async () => {
    vi.mocked(getReleaseBuildPage).mockImplementation(async (_project, options) => {
      const eligible = builds.filter((build) => !options?.cursor || build.version < Number(options.cursor));
      const items = eligible.slice(0, 25);
      return { items, hasMore: eligible.length > 25, nextCursor: eligible.length > 25 ? String(items.at(-1)!.version) : null };
    });
    const onSelectVersion = renderHistory();
    for (const count of [25, 50, 75, 100]) {
      await screen.findByText(`已加载 ${count} 条`);
      fireEvent.click(screen.getByRole('button', { name: '加载更早的构建' }));
    }
    await screen.findByText('已加载 120 条 · 已到末尾');
    expect(within(screen.getByRole('list', { name: '历史构建记录' })).getAllByRole('listitem')).toHaveLength(120);
    fireEvent.click(within(screen.getByRole('list', { name: '历史构建记录' })).getByRole('button', { name: /^v1 / }));
    expect(onSelectVersion).toHaveBeenCalledWith(1);
    expect(screen.queryByRole('button', { name: '加载更早的构建' })).toBeNull();
  });

  it('retains earlier pages when loading the next page fails and retries the same cursor', async () => {
    vi.mocked(getReleaseBuildPage).mockResolvedValueOnce({ items: builds.slice(0, 25), hasMore: true, nextCursor: '96' }).mockRejectedValueOnce(new Error('Connection lost')).mockResolvedValue({ items: builds.slice(25, 50), hasMore: false, nextCursor: null });
    renderHistory();
    await screen.findByText('已加载 25 条');
    fireEvent.click(screen.getByRole('button', { name: '加载更早的构建' }));
    await screen.findByRole('alert');
    expect(within(screen.getByRole('list', { name: '历史构建记录' })).getAllByRole('listitem')).toHaveLength(25);
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await screen.findByText('已加载 50 条 · 已到末尾');
    expect(vi.mocked(getReleaseBuildPage).mock.calls[2][1]?.cursor).toBe('96');
  });

  it('resets the cursor when filtering or locating a version', async () => {
    vi.mocked(getReleaseBuildPage).mockResolvedValue({ items: [], hasMore: false, nextCursor: null });
    renderHistory();
    await waitFor(() => expect(getReleaseBuildPage).toHaveBeenCalledOnce());
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'failed' } });
    await waitFor(() => expect(vi.mocked(getReleaseBuildPage).mock.calls.at(-1)?.[1]).toMatchObject({ cursor: null, status: 'failed' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'v3' } });
    fireEvent.click(screen.getByRole('button', { name: '搜索构建历史' }));
    await waitFor(() => expect(vi.mocked(getReleaseBuildPage).mock.calls.at(-1)?.[1]).toMatchObject({ cursor: null, query: 'v3', status: 'failed' }));
  });
});
