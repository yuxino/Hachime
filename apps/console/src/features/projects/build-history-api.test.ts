import { afterEach, describe, expect, it, vi } from 'vitest';
import { getReleaseBuildPage } from '../../utils/api';

afterEach(() => vi.unstubAllGlobals());
function mockPage(data: unknown) {
  const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ code: 0, data }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

describe('build history API contract', () => {
  it('requests cursor pagination with the project, status and search scope', async () => {
    const fetch = mockPage({ items: [{ version: 51 }], hasMore: true, nextCursor: '51' });
    const controller = new AbortController();
    await getReleaseBuildPage('mofu', { cursor: '76', status: 'ready', query: 'abcd', limit: 25 }, controller.signal);
    expect(fetch.mock.calls[0][0]).toBe('/api/v1/releases/projects/mofu/builds?pagination=cursor&limit=25&beforeVersion=76&status=ready&query=abcd');
    expect(fetch.mock.calls[0][1].signal.aborted).toBe(false);
    controller.abort();
    expect(fetch.mock.calls[0][1].signal.aborted).toBe(true);
  });
  it('reports legacy array responses instead of pretending all history was loaded', async () => {
    mockPage([]);
    await expect(getReleaseBuildPage('mofu')).rejects.toThrow('服务端尚未返回分页历史');
  });
  it.each([
    { items: [{ version: 76 }], hasMore: true, nextCursor: '76' },
    { items: [], hasMore: true, nextCursor: '50' },
    { items: [{ version: 51 }], hasMore: true, nextCursor: null },
  ])('rejects a page that cannot advance safely', async (page) => {
    mockPage(page);
    await expect(getReleaseBuildPage('mofu', { cursor: '76' })).rejects.toThrow('历史分页位置无效');
  });
});
