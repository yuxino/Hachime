import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

const workflow = readFileSync(resolve('test/fixtures/workflows/migrate-analytics.yml'), 'utf8');
const deployment = readFileSync(resolve('test/fixtures/workflows/deploy.yml'), 'utf8');
const ci = readFileSync(resolve('../../.github/workflows/ci.yml'), 'utf8');
const remote = workflow.split('          script: |\n')[1].split('\n').map(line => line.replace(/^ {12}/, '')).join('\n');
const gate = workflow.match(/          node <<'NODE'\n([\s\S]*?)          NODE/)![1].split('\n').map(line => line.replace(/^ {10}/, '')).join('\n');
const sha = 'a'.repeat(40);
const artifacts = ['package.json', 'package-lock.json', 'dist/scripts/migrate-analytics.js', 'dist/migrations/analytics.js', 'dist/migrations/analytics-dashboard.js', 'dist/migrations/analytics-visitors.js', 'dist/migrations/analytics-behavior.js', 'dist/migrations/analytics-telemetry.js'];

function simulate(mode: string, options: { id?: string; missing?: string; symlink?: string; npmFails?: boolean; applyFails?: boolean } = {}) {
  const sandbox = mkdtempSync(join(tmpdir(), 'mofu-analytics-migration-'));
  const migration = join(sandbox, 'mofu-api-migrations', '100-1');
  mkdirSync(join(migration, 'dist/scripts'), { recursive: true });
  mkdirSync(join(migration, 'dist/migrations'), { recursive: true });
  for (const artifact of artifacts) {
    if (options.missing === artifact) continue;
    if (options.symlink === artifact) {
      writeFileSync(join(migration, 'symlink-target'), '');
      symlinkSync(join(migration, 'symlink-target'), join(migration, artifact));
    } else writeFileSync(join(migration, artifact), '');
  }
  try {
    const result = spawnSync('/bin/bash', ['-c', `
      npm() { printf 'npm:%s:%s\\n' "$PWD" "$*"; [ "$SIMULATE_NPM_FAILURE" = 0 ]; }
      node() {
        if [ "$1" = '-e' ]; then return 0; fi
        printf 'migration:%s\\n' "$2"
        [ "$2" != '--apply' ] || [ "$SIMULATE_APPLY_FAILURE" = 0 ]
      }
      ${remote}
    `], { encoding: 'utf8', env: {
      PATH: process.env.PATH, HOME: sandbox,
      ANALYTICS_MIGRATION_ID: options.id ?? '100-1', ANALYTICS_MIGRATION_MODE: mode, ANALYTICS_MIGRATION_SHA: sha,
      SIMULATE_NPM_FAILURE: options.npmFails ? '1' : '0', SIMULATE_APPLY_FAILURE: options.applyFails ? '1' : '0',
    } });
    return { ...result, output: result.stdout + result.stderr, migration };
  } finally { rmSync(sandbox, { recursive: true, force: true }); }
}

async function verifyCi(runs: Record<string, unknown>[], status = 200) {
  const logs: string[] = [];
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const process = { env: { MIGRATION_SOURCE_SHA: sha, GITHUB_API_URL: 'https://api.github.com', GITHUB_REPOSITORY: 'owner/repo', GITHUB_TOKEN: 'workflow-test-token' }, exitCode: 0 };
  await runInNewContext(gate, {
    process, URLSearchParams, AbortSignal,
    console: { log: (value: string) => logs.push(value), error: (value: string) => logs.push(value) },
    fetch: async (url: string, init: { headers: Record<string, string> }) => { calls.push({ url, headers: init.headers }); return { ok: status === 200, status, json: async () => ({ workflow_runs: runs }) }; },
  });
  return { logs, calls, exitCode: process.exitCode };
}

describe('isolated analytics migration workflow', () => {
  it('is manual and main-only, shares the production lock, and gates apply on the real MySQL CI', () => {
    expect(workflow).toContain('workflow_dispatch:');
    expect(workflow).toContain("if: github.ref == 'refs/heads/main'");
    expect(workflow).toContain('default: check');
    expect(workflow).toContain("if: inputs.mode == 'apply'");
    expect(workflow).toContain('persist-credentials: false');
    for (const value of [workflow, deployment]) expect(value).toMatch(/concurrency:\n  group: mofu-api-production\n(?:.*\n)*?  cancel-in-progress: false/);
    // CI uses two-space block mappings. Inspect direct keys, never text embedded in a name or script.
    const fields = (block: string) => {
      const values: Record<string, string> = Object.create(null);
      for (const entry of block.trimEnd().split(/\n(?=\S)/)) {
        const key = /^[\w-]+(?=:)/.exec(entry)?.[0];
        if (!key || key in values) throw new Error('Expected unique CI workflow keys');
        const value = entry.slice(key.length + 1);
        values[key] = value.startsWith('\n') ? value.slice(1).replace(/^  /gm, '') : value.trim();
      }
      return values;
    };
    const checks = fields(fields(fields(ci).jobs).checks);
    expect(checks.if).toBeUndefined();
    const services = fields(checks.services);
    expect(Object.keys(services)).toEqual(['mysql']);
    expect(fields(services.mysql).image).toBe("${{ matrix.package == 'apps/server' && 'mysql:8.0' || '' }}");
    expect(fields(fields(checks.strategy).matrix)).toEqual({ package: '[apps/server, apps/console, packages/cli]' });
    expect(ci).toContain("MOFU_ANALYTICS_TEST_DATABASE: '1'");
    expect(workflow).not.toMatch(/\bpm2\b|\bsystemctl\b|\bGRANT\b|MOFU_ADMIN_TOKEN|MOFU_RELEASE_TOKEN/);
    expect(remote).not.toContain('${{');
    for (const line of workflow.match(/^\s*uses:.*$/gm) ?? []) expect(line).toMatch(/@[0-9a-f]{40}$/);
  });

  it.each(['check', 'apply'])('runs only explicit %s then verification from its isolated artifact directory', mode => {
    const result = simulate(mode);
    expect(result.status).toBe(0);
    expect(result.output).toContain(`npm:${result.migration}:ci --omit=dev --ignore-scripts`);
    expect(result.output.match(/migration:--\w+/g)).toEqual([`migration:--${mode}`, 'migration:--check']);
    expect(result.output).toContain(`source ${sha}`);
  });

  it.each(['apply; echo injected', 'apply\ncheck', '--apply', ''])('rejects an invalid mode before installing or running: %j', mode => {
    const result = simulate(mode);
    expect(result.status).not.toBe(0);
    expect(result.output).not.toMatch(/npm:|migration:/);
  });

  it('rejects traversal, absent imports and symlinked artifacts before any dependency installation', () => {
    for (const options of [{ id: '../100-1' }, { missing: 'dist/migrations/analytics-visitors.js' }, { symlink: 'package.json' }]) {
      const result = simulate('apply', options);
      expect(result.status).not.toBe(0);
      expect(result.output).not.toMatch(/npm:|migration:/);
    }
  });

  it('stops when installation or the requested migration fails', () => {
    const install = simulate('apply', { npmFails: true });
    expect(install.status).not.toBe(0);
    expect(install.output).not.toContain('migration:');
    const apply = simulate('apply', { applyFails: true });
    expect(apply.status).not.toBe(0);
    expect(apply.output.match(/migration:--\w+/g)).toEqual(['migration:--apply']);
    expect(apply.output).not.toContain('Analytics schema verified');
  });

  it('accepts successful CI only for the same main source without printing the workflow token', async () => {
    const result = await verifyCi([{ id: 12, head_sha: sha, head_branch: 'main', event: 'push', status: 'completed', conclusion: 'success' }]);
    expect(result.exitCode).toBe(0);
    expect(result.logs.join('\n')).toContain('Verified CI run 12');
    expect(result.logs.join('\n')).not.toContain('workflow-test-token');
    expect(result.calls[0].url).toContain(`/actions/workflows/ci.yml/runs?branch=main&head_sha=${sha}`);
  });

  it('blocks wrong-source, failed, incomplete or unreadable CI before remote apply', async () => {
    const success = { id: 1, head_sha: sha, head_branch: 'main', event: 'push', status: 'completed', conclusion: 'success' };
    for (const runs of [[], [{ ...success, head_sha: 'b'.repeat(40) }], [{ ...success, status: 'in_progress' }], [{ ...success, conclusion: 'failure' }, success], [{ ...success, event: 'pull_request' }]]) {
      expect((await verifyCi(runs)).exitCode).toBe(1);
    }
    const rejected = await verifyCi([], 403);
    expect(rejected.exitCode).toBe(1);
    expect(rejected.logs.join('\n')).not.toContain('workflow-test-token');
  });
});
