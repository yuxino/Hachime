import { afterEach, describe, expect, it, vi } from 'vitest';
import { activateReleaseBuild, getProjectOverviews } from './api';

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
describe('recoverable request errors', () => {
  it.each([[200, '无法识别'], [429, '频繁'], [502, '暂时不可用'], [413, '内容过大']] as const)('explains non-JSON HTTP %s', async (status, text) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<html>internal</html>', { status })));
    await expect(getProjectOverviews()).rejects.toThrow(text);
  });
  it('does not replay a write on network loss', async () => {
    const fetcher = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    vi.stubGlobal('fetch', fetcher);
    const snapshot = { expectedCurrentBuildId: null, expectedRevision: 0 };
    await expect(activateReleaseBuild(1, 'demo', snapshot)).rejects.toMatchObject({ status: 0, outcomeUnknown: true, message: expect.stringContaining('避免重复提交') });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual(snapshot);
  });
  it('aborts hanging reads with a retry hint', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn((_, init: RequestInit) => new Promise((_, reject) => {
      init.signal!.addEventListener('abort', () => reject(new Error()));
    })));
    const result = expect(getProjectOverviews()).rejects.toThrow('请求超时');
    await vi.advanceTimersByTimeAsync(25_000);
    await result;
  });
});
