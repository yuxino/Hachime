import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
vi.mock('../src/services/ci-task.service', () => ({ ciTaskService: {} }));
vi.mock('../src/services/release.service', () => ({ releaseService: {} }));
import { GithubReleaseTriggerService } from '../src/services/github-release-trigger.service';
import type { GitHubReleaseIdentity } from '../src/services/github-release-identity.service';
import type { CiTaskView } from '../src/services/ci-task.service';
const identity: GitHubReleaseIdentity = { repository: 'acme-labs/demo', repositoryOwner: 'acme-labs', repositoryId: '123', project: 'demo', ref: 'refs/heads/main', sha: 'a'.repeat(40), workflowRef: 'acme-labs/demo/.github/workflows/deploy.yml@refs/heads/main', eventName: 'push', runId: '42', runAttempt: '1', issuedAt: 1, expiresAt: 100 };
const task = { id: 1, kind: 'release', project: 'demo', repository: 'acme-labs/mofu-api', workflowRunId: '100', status: 'queued', conclusion: null, jobs: [{ secretLog: 'do not return' }] } as unknown as CiTaskView;
let directory: string;
beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), 'github-trigger-')); vi.stubEnv('MOFU_BOOTSTRAP_GITHUB_TOKEN', 'secret'); });
afterEach(async () => { await rm(directory, { recursive: true, force: true }); vi.unstubAllEnvs(); });
function harness() {
  let lock = Promise.resolve();
  const ci = {
    withDispatchLock: async <T>(_project: string, _kind: unknown, operation: () => Promise<T>): Promise<T> => {
      const current = lock; let release!: () => void; lock = new Promise(resolve => { release = resolve; });
      await current; try { return await operation(); } finally { release(); }
    },
    findActiveTask: vi.fn<() => Promise<CiTaskView | null>>(async () => null),
    upsertTask: vi.fn(async () => task), getTask: vi.fn(async () => task),
  };
  const repository = { id: 123, full_name: 'acme-labs/demo', default_branch: 'main', fork: false };
  const fetchImpl = vi.fn<typeof fetch>(async (url, init) => {
    if (init?.method === 'POST') return Response.json({ workflow_run_id: 100, html_url: 'https://github.com/acme-labs/mofu-api/actions/runs/100' });
    if (String(url).includes('/contents/')) return Response.json({ type: 'file', path: '.mofu-build.json', size: 99 });
    return Response.json(repository);
  });
  const service = new GithubReleaseTriggerService({ storePath: directory, ciService: ci, releaseService: { getAllProjects: async () => ['demo'] }, fetchImpl, githubRequestTimeoutMs: 20 });
  const posts = () => fetchImpl.mock.calls.filter(([, init]) => init?.method === 'POST');
  return { service, ci, fetchImpl, posts, repository };
}
describe('OIDC release dispatch ledger', () => {
  it('dispatches once under concurrent requests and run-attempt retries', async () => {
    const h = harness();
    const results = await Promise.all([h.service.trigger(identity, 'start'), h.service.trigger(identity, 'start')]);
    expect(results[0]).toEqual(results[1]); expect(h.posts()).toHaveLength(1);
    await h.service.trigger({ ...identity, runAttempt: '2', issuedAt: 2 }, 'start');
    expect(h.posts()).toHaveLength(1);
    const ledger = JSON.parse(await readFile(join(directory, '123-42.json'), 'utf8'));
    expect(ledger.state).toBe('dispatched'); expect(ledger.runId).toBe('100');
  });
  it('pins the marker and central input to the signed SHA without resolving moving main', async () => {
    const h = harness(); await h.service.trigger(identity, 'start');
    expect(h.fetchImpl.mock.calls.map(([url]) => String(url))).toContain(`https://api.github.com/repos/acme-labs/demo/contents/.mofu-build.json?ref=${identity.sha}`);
    expect(JSON.parse(String(h.posts()[0][1]!.body))).toEqual({ ref: 'main', inputs: { project: 'demo', source_sha: identity.sha } });
    expect(h.fetchImpl.mock.calls.some(([url]) => String(url).includes('/commits/'))).toBe(false);
  });
  it('returns busy without adopting an existing different-SHA run or writing a ledger', async () => {
    const h = harness(); h.ci.findActiveTask.mockResolvedValue(task);
    expect(await h.service.trigger({ ...identity, sha: 'b'.repeat(40) }, 'start')).toEqual({ state: 'busy', conclusion: null, workflowUrl: null, workflowRunId: null });
    expect(h.posts()).toHaveLength(0);
    await expect(h.service.trigger(identity, 'status')).rejects.toMatchObject({ statusCode: 404 });
  });
  it.each(['id', 'default_branch', 'full_name', 'fork'] as const)('rejects repository %s mismatches', async field => {
    const h = harness(); Object.assign(h.repository, { [field]: field === 'id' ? 124 : field === 'fork' ? true : 'wrong' });
    await expect(h.service.trigger(identity, 'start')).rejects.toThrow('仓库身份'); expect(h.posts()).toHaveLength(0);
  });
  it('does not downgrade a denied or absent marker to a source-repository deployment', async () => {
    const h = harness(); h.fetchImpl.mockImplementation(async url => String(url).includes('/contents/') ? new Response('', { status: 403 }) : Response.json(h.repository));
    await expect(h.service.trigger(identity, 'start')).rejects.toThrow('403'); expect(h.posts()).toHaveLength(0);
  });
  it.each(['timeout', 'invalid', 'http'] as const)('never repeats an uncertain %s dispatch', async mode => {
    const h = harness(); const original = h.fetchImpl.getMockImplementation()!;
    h.fetchImpl.mockImplementation(async (url, init) => {
      if (init?.method !== 'POST') return original(url, init);
      if (mode === 'timeout') return new Promise<Response>(() => {});
      return mode === 'http' ? new Response('', { status: 502 }) : Response.json({ workflow_run_id: 100, html_url: 'https://evil.test' });
    });
    await expect(h.service.trigger(identity, 'start')).rejects.toThrow('不确定');
    await expect(h.service.trigger(identity, 'start')).rejects.toThrow('不确定');
    await expect(h.service.trigger(identity, 'status')).rejects.toThrow('不确定'); expect(h.posts()).toHaveLength(1);
  });
  it('binds status to the full source identity and never returns jobs', async () => {
    const h = harness(); await h.service.trigger(identity, 'start');
    for (const changed of [{ sha: 'b'.repeat(40) }, { project: 'other', repository: 'acme-labs/other' }, { workflowRef: 'different' }]) await expect(h.service.trigger({ ...identity, ...changed }, 'status')).rejects.toThrow('身份不一致');
    for (const changed of [{ repositoryId: '124' }, { runId: '43' }]) await expect(h.service.trigger({ ...identity, ...changed }, 'status')).rejects.toMatchObject({ statusCode: 404 });
    h.ci.getTask.mockResolvedValue({ ...task, status: 'completed', conclusion: 'failure' });
    const result = await h.service.trigger(identity, 'start');
    expect(result).toEqual({ state: 'completed', conclusion: 'failure', workflowUrl: 'https://github.com/acme-labs/mofu-api/actions/runs/100', workflowRunId: '100' }); expect(h.posts()).toHaveLength(1);
  });
  it('recovers task persistence after a known dispatch without repeating it', async () => {
    const h = harness(); h.ci.upsertTask.mockRejectedValueOnce(new Error('disk'));
    await expect(h.service.trigger(identity, 'start')).rejects.toThrow('任务进度保存失败');
    expect((await h.service.trigger(identity, 'start')).state).toBe('queued'); expect(h.posts()).toHaveLength(1);
  });
  it('refuses non-main claims before any GitHub access', async () => {
    const h = harness();
    await expect(h.service.trigger({ ...identity, ref: 'refs/heads/feature' } as unknown as GitHubReleaseIdentity, 'start')).rejects.toThrow('身份不合法');
    expect(h.fetchImpl).not.toHaveBeenCalled();
  });
  it('refuses an unregistered project before accessing GitHub', async () => {
    const h = harness();
    await expect(h.service.trigger({ ...identity, project: 'missing', repository: 'acme-labs/missing' }, 'start')).rejects.toThrow('未注册');
    expect(h.fetchImpl).not.toHaveBeenCalled();
  });
  it.each([null, {}, { type: 'dir', path: '.mofu-build.json', size: 2 }, { type: 'file', path: '.mofu-build.json', size: 16385 }])('rejects an invalid marker without dispatch', async marker => {
    const h = harness(); h.fetchImpl.mockImplementation(async url => Response.json(String(url).includes('/contents/') ? marker : h.repository));
    await expect(h.service.trigger(identity, 'start')).rejects.toThrow(); expect(h.posts()).toHaveLength(0);
  });
  it.each(['null', '[]', '{bad', '{}'])('never treats a corrupt existing ledger as a new request: %s', async content => {
    const h = harness(); await writeFile(join(directory, '123-42.json'), content);
    await expect(h.service.trigger(identity, 'start')).rejects.toThrow(); expect(h.fetchImpl).not.toHaveBeenCalled();
  });
  it('does not expose a task linked to another project or run', async () => {
    const h = harness(); await h.service.trigger(identity, 'start');
    h.ci.getTask.mockResolvedValue({ ...task, workflowRunId: '999' });
    await expect(h.service.trigger(identity, 'status')).rejects.toThrow('任务身份不一致');
    expect(h.posts()).toHaveLength(1);
  });
  it('caps response payloads before dispatch', async () => {
    const h = harness(); h.fetchImpl.mockResolvedValue(Response.json({ excessive: 'a'.repeat(140000) }));
    await expect(h.service.trigger(identity, 'start')).rejects.toThrow('响应过大'); expect(h.posts()).toHaveLength(0);
  });

});
