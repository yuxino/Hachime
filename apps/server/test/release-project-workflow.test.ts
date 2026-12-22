import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { runInNewContext } from 'node:vm';

const workflowPath = resolve(process.cwd(), '.github/workflows/release-project.yml');

function readWorkflow(): string {
  return readFileSync(workflowPath, 'utf8');
}

function jobBlock(workflow: string, jobName: string): string {
  const match = workflow.match(
    new RegExp(`\\n  ${jobName}:\\n([\\s\\S]*?)(?=\\n  [a-z][a-z0-9-]*:\\n|$)`),
  );
  if (!match) throw new Error(`missing workflow job: ${jobName}`);
  return match[1];
}

function occurrences(value: string, pattern: RegExp): number {
  return value.match(pattern)?.length || 0;
}

describe('central project release workflow', () => {
  it('pins both the project and exact source commit across reruns', () => {
    const workflow = readWorkflow();
    const source = jobBlock(workflow, 'source-metadata');
    const build = jobBlock(workflow, 'build');

    expect(workflow).toContain('run-name: Release ${{ inputs.project }}');
    expect(occurrences(workflow, /^      [a-z_]+:\n        description:/gm)).toBe(2);
    expect(workflow).toContain('INPUT_PROJECT: ${{ inputs.project }}');
    expect(workflow).toContain('INPUT_SOURCE_SHA: ${{ inputs.source_sha }}');
    expect(source).toContain('^[a-z0-9][a-z0-9-]{0,62}$');
    expect(source).toContain('^[0-9a-f]{40}$');
    expect(source).toContain('ref: ${{ steps.validate-project.outputs.source_sha }}');
    expect(build).toContain('ref: ${{ needs.source-metadata.outputs.source_sha }}');
    expect(source).toContain('sourceSha !== process.env.EXPECTED_SOURCE_SHA');
    expect(build).toContain('test "$actual_sha" = "$EXPECTED_SOURCE_SHA"');
  });

  it('uses five visible trust-boundary jobs and immutable action revisions', () => {
    const workflow = readWorkflow();

    expect(workflow).toContain('name: Validate source metadata');
    expect(workflow).toContain('name: Reserve release');
    expect(workflow).toContain('name: Build ${{ needs.source-metadata.outputs.project }}');
    expect(workflow).toContain('name: Release ${{ needs.source-metadata.outputs.project }}');
    expect(workflow).toContain('name: Report release failure');
    expect(occurrences(
      workflow,
      /actions\/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1/g,
    )).toBe(2);
    expect(occurrences(
      workflow,
      /actions\/setup-node@820762786026740c76f36085b0efc47a31fe5020/g,
    )).toBe(3);
    expect(occurrences(
      workflow,
      /actions\/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02/g,
    )).toBe(3);
    expect(occurrences(
      workflow,
      /actions\/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093/g,
    )).toBe(4);
    expect(occurrences(
      workflow,
      /acme-labs\/hachime-release@9f677f76701d7dcbc425c1e85b52d35cf7249403/g,
    )).toBe(3);
    for (const usesLine of workflow.match(/^\s+-?\s*uses:\s+.+$/gm) || []) {
      expect(usesLine).toMatch(/@[0-9a-f]{40}$/);
    }
    expect(workflow).not.toContain('runner.temp');
  });

  it('keeps project code isolated from Release and OSS credentials', () => {
    const workflow = readWorkflow();
    const source = jobBlock(workflow, 'source-metadata');
    const reserve = jobBlock(workflow, 'reserve');
    const build = jobBlock(workflow, 'build');
    const release = jobBlock(workflow, 'release');
    const report = jobBlock(workflow, 'report-failure');

    for (const untrustedJob of [source, build]) {
      expect(untrustedJob).not.toMatch(/MOFU_RELEASE_TOKEN|OSS_ACCESS_KEY|OSS_BUCKET|OSS_REGION/);
      expect(occurrences(untrustedJob, /secrets\.MOFU_BOOTSTRAP_GITHUB_TOKEN/g)).toBe(1);
      expect(untrustedJob).toContain('persist-credentials: false');
    }
    expect(reserve).toContain('MOFU_RELEASE_TOKEN: ${{ secrets.MOFU_RELEASE_TOKEN }}');
    expect(reserve).not.toMatch(/OSS_ACCESS_KEY|MOFU_BOOTSTRAP_GITHUB_TOKEN/);
    expect(reserve).not.toContain('actions/checkout@');
    expect(release).toContain('MOFU_RELEASE_TOKEN: ${{ secrets.MOFU_RELEASE_TOKEN }}');
    expect(release).not.toMatch(/OSS_ACCESS_KEY|OSS_BUCKET|OSS_REGION|MOFU_BOOTSTRAP_GITHUB_TOKEN|actions\/checkout@/);
    expect(report).toContain('MOFU_RELEASE_TOKEN: ${{ secrets.MOFU_RELEASE_TOKEN }}');
    expect(report).not.toMatch(/OSS_|MOFU_BOOTSTRAP_GITHUB_TOKEN|actions\/checkout@/);
  });

  it('uses only the fixed metadata schema and fixed build commands', () => {
    const workflow = readWorkflow();
    const source = jobBlock(workflow, 'source-metadata');
    const build = jobBlock(workflow, 'build');

    for (const key of [
      'artifactDir',
      'nodeVersion',
      'packageManager',
      'schemaVersion',
      'template',
    ]) {
      expect(source).toContain(`'${key}'`);
    }
    expect(source).toContain("['react-ts', 'vue-ts', 'slidev']");
    expect(source).toContain("['npm', 'pnpm', 'yarn']");
    expect(source).toContain('config.nodeVersion !== 22');
    expect(source).toContain("config.artifactDir !== 'dist'");
    expect(build).toContain('npm ci --ignore-scripts');
    expect(build).toContain('corepack pnpm install --frozen-lockfile --ignore-scripts');
    expect(build).toContain('YARN_ENABLE_SCRIPTS=false corepack yarn install --immutable');
    expect(build).toContain('npm run build -- --base ./');
    expect(build).toContain('corepack pnpm run build -- --base ./');
    expect(build).toContain('corepack yarn run build -- --base ./');
    expect(build).not.toMatch(/eval|bash -c|sh -c/);
  });

  it('never sends reserve state to build and fails closed after release starts', () => {
    const workflow = readWorkflow();
    const reserve = jobBlock(workflow, 'reserve');
    const build = jobBlock(workflow, 'build');
    const release = jobBlock(workflow, 'release');
    const report = jobBlock(workflow, 'report-failure');

    expect(reserve).toContain('state_artifact_id: ${{ steps.upload-state.outputs.artifact-id }}');
    expect(reserve).toContain('run_attempt: ${{ steps.reserve-provenance.outputs.run_attempt }}');
    expect(workflow).toContain('EXPECTED_RUN_ATTEMPT: ${{ needs.reserve.outputs.run_attempt }}');
    expect(build).not.toMatch(/state_artifact_id|hachime-release-reserve-state|download-artifact/);
    expect(release).toContain('artifact-ids: ${{ needs.reserve.outputs.state_artifact_id }}');
    expect(release).toContain('artifact-ids: ${{ needs.build.outputs.build_artifact_id }}');
    expect(report).toContain('RELEASE_RESULT: ${{ needs.release.result }}');
    expect(report).toContain("process.env.RELEASE_RESULT !== 'skipped' && !finalExists");
    expect(report).toContain('refusing to use stale reserve state');
    expect(report).toContain('artifact-ids: ${{ needs.release.outputs.failure_state_artifact_id }}');
    expect(report).toContain('artifact-ids: ${{ needs.reserve.outputs.state_artifact_id }}');
    expect(occurrences(workflow, /merge-multiple: true/g)).toBe(4);
    expect(occurrences(workflow, /MAX_FILES = 50_000/g)).toBe(2);
    expect(occurrences(workflow, /MAX_BYTES = 2 \* 1024 \* 1024 \* 1024/g)).toBe(2);
  });
});


describe('central project check execution', () => {
  function checkSource() {
    const build = jobBlock(readWorkflow(), 'build');
    const step = build.split('      - name: Check and test project\n')[1]?.split('\n      - name: ')[0];
    if (!step) throw new Error('missing check step');
    const source = step.match(/node <<'NODE'\n([\s\S]*?)\n          NODE/)?.[1];
    if (!source) throw new Error('missing check script');
    return { build, step, source };
  }
  function runChecks(scripts: Record<string, string>, manager: string, results: object[] = []) {
    const calls: unknown[][] = [];
    const exit = vi.fn((status: number) => { throw new Error(`exit:${status}`); });
    const run = () => runInNewContext(checkSource().source, {
      require(name: string) {
        if (name === 'node:fs') return { readFileSync: () => JSON.stringify({ scripts }) };
        if (name === 'node:child_process') return { spawnSync: (...args: unknown[]) => { calls.push(args); return results[calls.length - 1] ?? { status: 0 }; } };
        throw new Error(`unexpected import ${name}`);
      },
      process: { env: { PACKAGE_MANAGER: manager, CI: 'true' }, exit }, console: { log() {} },
    });
    return { calls, run, exit };
  }
  it.each(['npm', 'pnpm', 'yarn'])('runs check then tests through %s without a shell', manager => {
    const state = runChecks({ check: 'tsc', lint: 'eslint', test: 'vitest run' }, manager);
    state.run();
    expect(state.calls.map(call => call.slice(0, 2))).toEqual(['check', 'test'].map(script => manager === 'npm' ? ['npm', ['run', script]] : ['corepack', [manager, 'run', script]]));
    expect(state.calls[0][2]).toEqual({ stdio: 'inherit', env: { PACKAGE_MANAGER: manager, CI: 'true' } });
    expect(state.exit).not.toHaveBeenCalled();
  });
  it('falls back to lint and does not invent missing scripts', () => {
    const lint = runChecks({ lint: 'eslint', test: 'vitest run' }, 'npm'); lint.run();
    expect(lint.calls.map(call => call[1])).toEqual([['run', 'lint'], ['run', 'test']]);
    const none = runChecks({ build: 'vite build' }, 'npm'); none.run();
    expect(none.calls).toEqual([]);
  });
  it.each([{ status: 7 }, { status: null, signal: 'SIGTERM' }, { error: new Error('spawn failed'), status: null }])('stops on failure instead of continuing to test/build: %j', result => {
    const state = runChecks({ check: 'tsc', test: 'vitest run' }, 'npm', [result]);
    expect(state.run).toThrow(/^exit:/);
    expect(state.calls).toHaveLength(1);
    expect(state.exit).toHaveBeenCalledWith(result.status || 1);
  });
  it('makes checks a blocking dependency of publication and reports a failed build', () => {
    const workflow = readWorkflow();
    const { build, step } = checkSource();
    expect(build.indexOf('Install dependencies')).toBeLessThan(build.indexOf('Check and test project'));
    expect(build.indexOf('Check and test project')).toBeLessThan(build.indexOf('Build project'));
    expect(step).not.toMatch(/continue-on-error|secrets\.|MOFU_RELEASE_TOKEN|OSS_ACCESS_KEY/);
    expect(build).toContain('timeout-minutes: 25');
    expect(jobBlock(workflow, 'release')).toMatch(/needs:[\s\S]*?- build/);
    expect(jobBlock(workflow, 'release').split('    steps:')[0]).not.toContain('always()');
    expect(jobBlock(workflow, 'report-failure')).toContain("needs.release.result != 'success'");
    expect(jobBlock(workflow, 'report-failure')).toContain('command: fail-pending');
  });
});
