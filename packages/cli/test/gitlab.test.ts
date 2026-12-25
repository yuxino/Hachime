import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { collectGitLabContext, gitLabRequestKey } from '../src/gitlab.js';
import { resolveCliProject, resolveProject, runReleaseWorkflow } from '../src/index.js';

const env = {
  GITLAB_CI: 'true', CI_SERVER_URL: 'https://GitLab.example.com:8443/scm/',
  CI_PROJECT_ID: '17', CI_PROJECT_PATH: 'group/sub-group/Docs_UI', CI_PIPELINE_ID: '200',
  CI_JOB_NAME: 'publish', CI_JOB_ID: '234', CI_COMMIT_REF_NAME: 'release/v3',
  CI_COMMIT_SHA: 'a'.repeat(40), CI_NODE_INDEX: '1',
};
const context = collectGitLabContext(env)!;

describe('GitLab CI identity', () => {
  it('does not infer GitLab from generic CI variables', () => {
    expect(collectGitLabContext({ ...env, GITLAB_CI: undefined, CI: 'true' })).toBeNull();
  });

  it('derives canonical links from a self-managed instance, ignoring untrusted URLs', () => {
    expect(collectGitLabContext({
      ...env,
      CI_JOB_URL: 'https://malicious.example.com',
      CI_PIPELINE_URL: 'https://other.example.com',
      CI_REPOSITORY_URL: 'https://gitlab-ci-token:secret@example.com/',
    })).toEqual({
      serverUrl: 'https://gitlab.example.com:8443/scm', repository: env.CI_PROJECT_PATH,
      projectId: '17', projectUrl: 'https://gitlab.example.com:8443/scm/group/sub-group/Docs_UI',
      pipelineId: '200', pipelineUrl: 'https://gitlab.example.com:8443/scm/group/sub-group/Docs_UI/-/pipelines/200',
      jobId: '234', jobUrl: 'https://gitlab.example.com:8443/scm/group/sub-group/Docs_UI/-/jobs/234',
      ref: env.CI_COMMIT_REF_NAME, sha: env.CI_COMMIT_SHA,
    });
  });

  it.each([
    ['CI_SERVER_URL', 'https://user:secret@example.com'], ['CI_SERVER_URL', 'https://example.com?secret'],
    ['CI_SERVER_URL', 'https://example.com/root/../secret'], ['CI_SERVER_URL', 'file:///secret'],
    ['CI_SERVER_URL', 'https://example.com\\secret'], ['CI_PROJECT_PATH', 'group/../secret'],
    ['CI_PROJECT_PATH', 'group/%2e%2e/secret'], ['CI_PROJECT_PATH', 'group//secret'],
    ['CI_PIPELINE_ID', ''], ['CI_PROJECT_ID', '-23'], ['CI_JOB_ID', '1/secret'],
    ['CI_COMMIT_REF_NAME', 'release\nsecret'], ['CI_COMMIT_SHA', 'secret'],
  ])('rejects invalid %s without echoing its value', (name, bad) => {
    const read = () => collectGitLabContext({ ...env, [name]: bad });
    expect(read).toThrow(name);
    expect(read).not.toThrow('secret');
  });

  it('retains the job identity across retries and separates hosts, repositories, jobs, refs and destinations', () => {
    const key = gitLabRequestKey(context, 'docs-ui', env);
    expect(key).toMatch(/^gitlab:[a-f0-9]{64}$/);
    expect(gitLabRequestKey({ ...context, jobId: '345' }, 'docs-ui', env)).toBe(key);
    expect(gitLabRequestKey(context, 'other-site', env)).not.toBe(key);
    for (const changed of [
      { CI_SERVER_URL: 'https://example.org' }, { CI_PROJECT_ID: '42' }, { CI_PIPELINE_ID: '201' },
      { CI_JOB_NAME: 'preview' }, { CI_NODE_INDEX: '2' }, { CI_COMMIT_REF_NAME: 'main' },
    ]) {
      const other = { ...env, ...changed };
      expect(gitLabRequestKey(collectGitLabContext(other)!, 'docs-ui', other)).not.toBe(key);
    }
  });
});

describe('GitLab release workflow', () => {
  const request = vi.fn<typeof fetch>();
  const reservation = (status: string | undefined) => Response.json({ code: 0, data: {
    id: 123, project: 'docs-ui', version: 2, status,
    publicUrl: 'https://cdn.example.org/docs-ui/2/', ossPrefix: 'fe-build/docs-ui/2/',
    ossBucket: 'demo', ossRegion: 'local',
  } });
  let dir: string;
  let statePath: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'hachime-gitlab-'));
    statePath = path.join(dir, '.release-build.json');
    await mkdir(path.join(dir, 'dist'));
    await writeFile(path.join(dir, 'dist/index.html'), 'demo');
    vi.spyOn(process, 'cwd').mockReturnValue(dir);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.stubGlobal('fetch', request.mockReset());
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    vi.stubEnv('GITHUB_REPOSITORY', 'wrong/other-project');
    vi.stubEnv('GITHUB_RUN_ID', '999');
    vi.stubEnv('CI_REPOSITORY_URL', 'https://gitlab-ci-token:secret@gitlab.example.com');
    vi.stubEnv('HACHIME_CONFIG_PATH', path.join(dir, 'config.json'));
    vi.stubEnv('HACHIME_API_URL', 'https://hachime.example.org/api/v1');
    vi.stubEnv('HACHIME_RELEASE_TOKEN', 'publisher');
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await rm(dir, { recursive: true, force: true });
  });

  it('uses the repository basename for deploy and reserve, while preserving explicit overrides', async () => {
    expect(await resolveCliProject('')).toBe('docs-ui');
    expect(await resolveProject('')).toBe('docs-ui');
    await writeFile(path.join(dir, '.hachime.json'), '{"project":"explicit-project"}');
    expect(await resolveCliProject('')).toBe('explicit-project');
    expect(await resolveCliProject('override')).toBe('override');
    expect(await resolveProject('override')).toBe('override');
  });

  it('sends only allowlisted fields, retains the state on cross-pipeline reuse and never touches the wrong build', async () => {
    request.mockResolvedValueOnce(reservation('pending'));
    await runReleaseWorkflow(['reserve']);
    const body = JSON.parse(String(request.mock.calls[0][1]?.body));
    expect(body).toMatchObject({
      requestKey: gitLabRequestKey(context, 'docs-ui', env),
      buildInfo: {
        gitlab: context, deploySource: 'gitlab', project: 'docs-ui',
        github: { repository: null, runId: null }, gitBranch: env.CI_COMMIT_REF_NAME, gitCommit: env.CI_COMMIT_SHA,
      },
    });
    const saved = await readFile(statePath, 'utf8');
    expect(saved + JSON.stringify(body)).not.toMatch(/secret|publisher|other-project/);
    vi.stubEnv('CI_PIPELINE_ID', '201');
    await expect(runReleaseWorkflow(['release'])).rejects.toThrow('不属于当前 GitLab 作业');
    expect(request).toHaveBeenCalledOnce();
    expect(await readFile(statePath, 'utf8')).toBe(saved);
  });

  it.each(['active', 'uploaded'])('never overwrites a completed %s version or changes its policy', async status => {
    vi.stubEnv('HACHIME_ADMIN_TOKEN', 'admin');
    request.mockResolvedValueOnce(reservation(status));
    await runReleaseWorkflow(['deploy', 'dist', '--pass', 'off']);
    expect(request).toHaveBeenCalledOnce();
    expect(request.mock.calls[0][0]).toContain('/reserve');
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining('跳过重复上传'));
    await expect(readFile(statePath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('keeps one job key when preview intent changes across retries and respects the conflict', async () => {
    const staged = (await reservation('uploaded').json()).data;
    request.mockResolvedValueOnce(Response.json({ code: 0, data: {
      ...staged, activationModeSnapshot: 'stage', previewId: '1234'.repeat(6),
    } })).mockResolvedValueOnce(Response.json({ code: 409, message: 'conflict' }, { status: 409 }));
    await runReleaseWorkflow(['deploy', 'dist', '--preview']);
    vi.stubEnv('CI_JOB_ID', '900');
    await expect(runReleaseWorkflow(['deploy', 'dist'])).rejects.toThrow('409');
    const key = gitLabRequestKey(context, 'docs-ui', env);
    expect(request.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).requestKey)).toEqual([key, key]);
  });

  it('revalidates cached reservations before writing and skips the build on completed retries', async () => {
    request.mockResolvedValueOnce(reservation('pending')).mockResolvedValueOnce(reservation('active'));
    await runReleaseWorkflow(['reserve']);
    vi.stubEnv('CI_JOB_ID', '900');
    await runReleaseWorkflow(['deploy', '--build']);
    const keys = request.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).requestKey);
    expect(keys).toEqual([gitLabRequestKey(context, 'docs-ui', env), keys[0]]);
    await expect(readFile(statePath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it.each(['failed', 'unknown', undefined])('stops on an unsafe reservation status of %s', async status => {
    request.mockResolvedValueOnce(reservation(status));
    await expect(runReleaseWorkflow(['deploy', 'dist'])).rejects.toThrow(status === 'failed' ? /新流水线/ : /构建状态/);
    expect(request).toHaveBeenCalledOnce();
    await expect(readFile(statePath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('never marks an already uploaded version failed after losing local state', async () => {
    request.mockResolvedValueOnce(reservation('uploaded'));
    await runReleaseWorkflow(['fail-pending']);
    expect(request).toHaveBeenCalledOnce();
    expect(request.mock.calls[0][0]).toContain('/reserve');
  });

  it('clears a stale reservation only after verifying the failed version identity', async () => {
    request.mockResolvedValueOnce(reservation('pending'));
    await runReleaseWorkflow(['reserve']);
    const stale = await readFile(statePath, 'utf8');
    const other = await reservation('failed').json();
    other.data.id += 1;
    request.mockResolvedValueOnce(Response.json(other));
    await expect(runReleaseWorkflow(['release'])).rejects.toThrow('不符');
    expect(await readFile(statePath, 'utf8')).toBe(stale);
    request.mockResolvedValueOnce(reservation('failed'));
    await expect(runReleaseWorkflow(['release'])).rejects.toThrow('新流水线');
    await expect(readFile(statePath)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
