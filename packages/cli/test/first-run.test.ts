import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { runLoginCommand, runRollbackCommand } from '../src/commands.js';
import { normalizeApiBaseUrl, readCliConfig } from '../src/config.js';
import { parseArgs, renderWorkflowTemplate, resolveGithubActionRef, runReleaseWorkflow } from '../src/index.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('uses one API prefix and rejects credentials or query parameters in API URLs', () => {
  expect(normalizeApiBaseUrl('https://HOST.test/')).toBe('https://host.test/api/v1');
  expect(normalizeApiBaseUrl('http://localhost:2003/api/v1/')).toBe('http://localhost:2003/api/v1');
  expect(() => normalizeApiBaseUrl('https://user:password@host.test/')).toThrow();
  expect(() => normalizeApiBaseUrl('https://host.test/api/v1?token=1')).toThrow();
});

it('scopes stored credentials to a single instance, including when switching with --api', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'hachime-login-'));
  const config = path.join(dir, 'cli.json');
  vi.stubEnv('HACHIME_CONFIG_PATH', config);
  vi.stubEnv('HACHIME_ADMIN_TOKEN', '');
  vi.stubEnv('MOFU_ADMIN_TOKEN', '');
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  const request = vi.fn();
  vi.stubGlobal('fetch', request);
  try {
    await runLoginCommand(parseArgs(['login', '--api', 'https://old.test', '--release-token', 'before-release', '--admin-token', 'before-admin']), '');
    expect((await fs.stat(config)).mode & 0o777).toBe(0o600);
    await expect(runReleaseWorkflow(['ls', '--api', 'https://new.test'])).rejects.toThrow('HACHIME_ADMIN_TOKEN');
    expect(request).not.toHaveBeenCalled();
    await runLoginCommand(parseArgs(['login', '--api', 'https://new.test', '--release-token', '--new-release']), '');
    expect(await readCliConfig()).toEqual({ apiBaseUrl: 'https://new.test/api/v1', releaseToken: '--new-release' });
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/before-release|before-admin|--new-release/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

it('looks up a requested version directly even outside the recent history page', async () => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  const request = vi.fn().mockResolvedValueOnce({ id: 42, version: 1, status: 'uploaded' })
    .mockResolvedValueOnce({ version: 1 });
  const ctx = { apiBaseUrl: 'https://host.test/api/v1', adminToken: 'admin', request };
  await runRollbackCommand(ctx, 'site', 'v1');
  expect(request.mock.calls.map(call => call[2])).toEqual([
    '/releases/projects/site/builds/version/1', '/releases/projects/site/builds/42/activate',
  ]);
  await expect(runRollbackCommand(ctx, 'site', '-1')).rejects.toThrow('无效版本号');
  expect(request).toHaveBeenCalledTimes(2);
});

it('validates flags and restricts generated workflow paths to the repository', () => {
  expect(() => parseArgs(['deploy', '--project', '--dir', 'dist'])).toThrow('缺少参数值');
  expect(() => parseArgs(['deploy', '--protject'])).toThrow('无法识别');
  for (const input of ['../out', '/private/out', 'out && echo test', 'out\n    bad: yes']) {
    expect(() => renderWorkflowTemplate(input)).toThrow('相对路径');
  }
  for (const value of ['owner/project@main\nextra: config', 'single', 'owner/repo@bad value', 'owner/repo/../cli@branch', 'owner/repo@ref # comment']) {
    expect(() => resolveGithubActionRef({ HACHIME_GITHUB_ACTION: value })).toThrow(/GITHUB_ACTION/);
  }
  expect(renderWorkflowTemplate('dist')).toContain('persist-credentials: false');
  expect(resolveGithubActionRef({ HACHIME_GITHUB_ACTION: 'owner/fork/cli@sha' })).toBe('owner/fork/cli@sha');
  expect(resolveGithubActionRef({ MOFU_GITHUB_ACTION: 'owner/fork/old@sha' })).toBe('owner/fork/old@sha');
});
