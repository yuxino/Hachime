import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runListProjectsCommand, runListVersionsCommand, runRollbackCommand } from '../src/commands.js';
import { describeBuild, publicOrigin } from '../src/version-label.js';

const previewId = 'abc0123456789def01234567';
const target = {
  id: 785321, project: 'demo', version: 6482, previewId,
  versionUrl: 'https://pv-' + previewId + '.example.test',
  buildInfo: { gitTag: 'spring-27', gitCommit: '9abcd7ef9a' }, isCurrent: false, status: 'uploaded',
};
const active = { ...target, isCurrent: true, status: 'active' };
const request = vi.fn();
const ctx = { apiBaseUrl: 'https://example.test/api/v1', adminToken: 'test', request };
const endpoint = '/releases/projects/demo/builds';
function page(items: unknown[], nextCursor: string | null = null) {
  return { items, hasMore: nextCursor != null, nextCursor };
}

beforeEach(() => {
  request.mockReset();
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => { vi.restoreAllMocks(); });

it('uses a tag, then a short commit, then the external selector, suppressing unsafe text and credentials', () => {
  expect(describeBuild(target)).toBe('spring-27 · pv-abc0123456');
  expect(describeBuild({ ...target, buildInfo: { gitTag: 'release\nbad', commit: 'ABC123DEF' } })).toBe('abc123de · pv-abc0123456');
  expect(describeBuild({ ...target, versionLabel: 'abc0123456', buildInfo: null })).toBe('pv-abc0123456');
  expect(describeBuild({ version: 7 })).toBe('v7');
  expect(describeBuild({ version: 7, previewId, createdAt: '2026-10-01T13:30:00+08:00' }))
    .toBe('2026-10-01 05:30:00 UTC · pv-abc0123456');
  for (const raw of ['javascript:alert(1)', target.versionUrl + '/#token', target.versionUrl + '?key=signed',
    'https://me:password@site.test', 'https://demo-v6482.host.test']) {
    expect(publicOrigin(raw, previewId)).toBeNull();
  }
});

it('shows an environment as private, prints preview instructions and never creates a share grant', async () => {
  request.mockResolvedValueOnce([{ project: 'demo', currentVersion: 6482, currentVersionLabel: 'spring-27',
    currentPreviewId: previewId, accessPolicy: 'public', isEnvironment: true }])
    .mockResolvedValueOnce([target]);
  await runListProjectsCommand(ctx);
  await runListVersionsCommand(ctx, 'demo');
  const output = vi.mocked(console.log).mock.calls.flat().join('\n');
  expect(output).toContain('私有环境');
  expect(output).toContain('spring-27 · pv-abc0123456');
  expect(output).toContain(target.versionUrl);
  expect(output).toContain('需要授权');
  expect(output).not.toMatch(/785321|6482|public/);
  expect(request.mock.calls.map(call => call[3].method)).toEqual(['GET', 'GET']);
});

describe('external rollback selector', () => {
  it.each(['pv-abc0123456', 'abc0123456', previewId, 'pv-' + previewId.toUpperCase()])('checks every page before activating %s', async raw => {
    request.mockResolvedValueOnce(page([{ ...target, version: 7000, previewId: 'f'.repeat(24) }], '7000'))
      .mockResolvedValueOnce(page([target])).mockResolvedValueOnce(active);
    await runRollbackCommand(ctx, 'demo', raw);
    expect(request.mock.calls.map(call => call[2])).toEqual([
      endpoint + '?pagination=cursor&limit=100', endpoint + '?pagination=cursor&limit=100&beforeVersion=7000',
      endpoint + '/785321/activate',
    ]);
    expect(console.log).toHaveBeenCalledWith('已将项目 demo 切换到 spring-27 · pv-abc0123456');
  });

  it('never interprets a digits-only external identifier as a numeric version', async () => {
    const id = '123456789012345678901234';
    request.mockResolvedValueOnce(page([{ ...active, previewId: id }]));
    await runRollbackCommand(ctx, 'demo', id);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][2]).toContain('pagination=cursor');
  });

  it('does not switch if a later page contains another matching build', async () => {
    request.mockResolvedValueOnce(page([target], '6482')).mockResolvedValueOnce(page([
      { ...target, version: 4, previewId: 'abc0123456' + 'a'.repeat(14), status: 'failed' },
    ]));
    await expect(runRollbackCommand(ctx, 'demo', 'pv-abc0123456')).rejects.toThrow(/多个版本/);
    expect(request.mock.calls.every(call => call[3].method === 'GET')).toBe(true);
  });

  it.each([
    page([]), page([{ ...target, project: 'other' }]), page([{ ...target, status: 'pending' }]),
    page([target], '1234'), page([{ ...target, previewId: null }]), [target],
  ])('rejects missing, incomplete, wrong-project or unready snapshots (%#)', async snapshot => {
    request.mockResolvedValueOnce(snapshot);
    await expect(runRollbackCommand(ctx, 'demo', 'pv-abc0123456')).rejects.toThrow();
    expect(request.mock.calls.map(call => call[3].method)).toEqual(['GET']);
  });

  it('rejects a conflicting acknowledgement even if the version number matches', async () => {
    request.mockResolvedValueOnce(page([target])).mockResolvedValueOnce({ ...active, previewId: 'a'.repeat(24) });
    await expect(runRollbackCommand(ctx, 'demo', 'pv-abc0123456')).rejects.toThrow(/无法确认/);
    expect(console.log).not.toHaveBeenCalled();
  });
});
