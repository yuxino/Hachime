import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWorkflowTemplate, runReleaseWorkflow } from '../src/index.js';

describe('composite action outputs', () => {
  const manifest = readFileSync(new URL('../action.yml', import.meta.url), 'utf8');
  const script = manifest.match(/node <<'EOF'\n([\s\S]+?)\n +EOF/)?.[1] ?? '';
  const project = 'studio-stg';
  const build = {
    project,
    version: 42,
    ossPrefix: 'fe-build/studio-stg/42/',
    publicUrl: 'https://cdn.example.com/fe-build/studio-stg/42/',
  };

  function reserveInfo(reservedBuild: typeof build, regular = true) {
    const append = vi.fn();
    const run = () => runInNewContext(script, {
      URL,
      process: { cwd: () => '/workspace', env: { GITHUB_OUTPUT: '/outputs' } },
      require: (name: string) => {
        if (name === 'node:path') return path;
        if (name !== 'node:fs') throw new Error('Unexpected dependency');
        return {
          lstatSync: () => ({ isFile: () => regular }),
          readFileSync: () => JSON.stringify({ project, reservedBuild }),
          appendFileSync: append,
        };
      },
    });
    return { append, run };
  }

  it('exports a single line per build field and no other reservation data', () => {
    const { run, append } = reserveInfo(build);
    run();
    expect(append.mock.calls).toEqual([['/outputs', [
      'project=studio-stg', 'version=42', 'oss-prefix=fe-build/studio-stg/42/',
      'public-url=https://cdn.example.com/fe-build/studio-stg/42', '',
    ].join('\n')]]);
  });

  it('rejects inconsistent identities, symlinks and malformed URL outputs', () => {
    const invalid = [
      reserveInfo(build, false),
      reserveInfo({ ...build, project: 'studio' }),
      reserveInfo({ ...build, version: 11 }),
      reserveInfo({ ...build, ossPrefix: 'other/' }),
      reserveInfo({ ...build, publicUrl: 'https://cdn.example.com/\nproject=other' }),
      reserveInfo({ ...build, publicUrl: 'https://cdn.example.com/?private=fixture' }),
      reserveInfo({ ...build, publicUrl: 'https://example:fixture@cdn.example.com/' }),
    ];
    for (const { run, append } of invalid) {
      expect(run).toThrow(/Invalid/);
      expect(append).not.toHaveBeenCalled();
    }
  });
});

describe('init workspace safeguards', () => {
  let tempDir: string;
  async function workspace() {
    tempDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hachime-init-')));
    vi.spyOn(process, 'cwd').mockReturnValue(tempDir);
    return tempDir;
  }

  afterEach(async () => {
    vi.restoreAllMocks();
    if (tempDir) await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('leaves no workflow when package.json is invalid', async () => {
    const dir = await workspace();
    await fs.writeFile(path.join(dir, 'package.json'), '{');
    await expect(runReleaseWorkflow(['init', '--project', 'studio-stg'])).rejects.toThrow(/package.json/);
    expect(await fs.readdir(dir)).toEqual(['package.json']);
  });

  it.skipIf(process.platform === 'win32')('refuses symlinked destinations even with --force', async () => {
    const dir = await workspace();
    const sample = path.join(dir, 'other');
    await fs.mkdir(sample);
    const run = () => runReleaseWorkflow(['init', '--force', '--project', 'studio-stg']);
    await fs.symlink(sample, path.join(dir, '.github'));
    await expect(run()).rejects.toThrow(/符号链接/);
    expect(await fs.readdir(sample)).toEqual([]);
    await fs.unlink(path.join(dir, '.github'));
    await fs.writeFile(path.join(sample, 'package.json'), '{}');
    await fs.symlink(path.join(sample, 'package.json'), path.join(dir, 'package.json'));
    await expect(run()).rejects.toThrow(/符号链接/);
    expect(await fs.readFile(path.join(sample, 'package.json'), 'utf8')).toBe('{}');
  });

  // Generated workflows run on ubuntu-latest with GNU coreutils. Exercise
  // their exact Bash blocks on hosts providing the same commands.
  it.skipIf(spawnSync('sha256sum', ['--version']).status !== 0 || process.platform === 'win32')(
    'checks the original reservation and refuses substituted output directories', async () => {
      const dir = await workspace();
      const workflow = renderWorkflowTemplate('public/build', 'studio-stg');
      const state = path.join(dir, '.release-build.json');
      const output = path.join(dir, 'outputs');
      const step = (name: string, extra = {}) => {
        const script = workflow.split('      - name: ' + name + '\n')[1]?.split('\n      - name:')[0]?.split('run: |\n')[1];
        expect(script).toBeTruthy();
        return spawnSync('bash', ['-eo', 'pipefail', '-c', script], {
          cwd: dir,
          env: {
            PATH: process.env.PATH, HACHIME_API_BASE_URL: 'https://example.org/api/v1',
            GITHUB_OUTPUT: output, GITHUB_WORKSPACE: dir, OUTPUT_DIR: 'public/build', ...extra,
          },
        }).status;
      };
      expect(step('Check release configuration')).toBe(0);
      expect(step('Check release configuration', { HACHIME_API_BASE_URL: 'http://example.org/api/v1' })).toBe(1);
      await fs.writeFile(state, '{"project":"studio-stg"}');
      expect(step('Check release configuration')).toBe(1);
      expect(step('Record reservation checksum')).toBe(0);
      const checksum = (await fs.readFile(output, 'utf8')).trim().split('=')[1];
      expect(checksum).toMatch(/^[a-f0-9]{64}$/);
      const integrity = () => step('Check reservation before publication or failure reporting', { EXPECTED_CHECKSUM: checksum });
      expect(integrity()).toBe(0);
      await fs.writeFile(state, '{"project":"other"}');
      expect(integrity()).toBe(1);
      await fs.unlink(state);
      expect(integrity()).toBe(1);
      await fs.symlink(output, state);
      expect(integrity()).toBe(1);
      const build = path.join(dir, 'public/build');
      await fs.mkdir(build, { recursive: true });
      expect(step('Check build output')).toBe(1);
      await fs.writeFile(path.join(build, 'index.html'), 'fixture');
      expect(step('Check build output')).toBe(0);
      await fs.rename(build, path.join(dir, 'other'));
      await fs.symlink(path.join(dir, 'other'), build);
      expect(step('Check build output')).toBe(1);
    },
  );
});
