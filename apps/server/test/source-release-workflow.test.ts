import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const workflow = () => readFileSync(resolve(process.cwd(), 'scripts/templates/hachime-release.yml'), 'utf8');
const runUrl = 'https://github.com/team/central-site/actions/runs/123';
type State = { state: string; workflowRunId?: string; workflowUrl?: string; conclusion?: string };
type ExecutionOptions = {
  delayMs?: number;
  apiFailure?: boolean;
  invalidIdentity?: boolean;
  malformed?: 'identity' | 'gateway';
  env?: Record<string, string>;
};
function execution(states: (State | Error)[], options: ExecutionOptions = {}) {
  const source = workflow().match(/node --input-type=module <<'NODE'\n([\s\S]*?)\n          NODE/)?.[1]
    .replace(/^\s*import .*;\n/gm, '');
  if (!source) throw new Error('Missing source workflow script');
  let now = 0;
  const actions: string[] = [];
  const tokenUrls: string[] = [];
  const summary = vi.fn();
  const logs = vi.fn();
  async function json(source: 'identity' | 'gateway', body: object) {
    if (options.malformed === source) throw new SyntaxError('Unexpected token in "untrusted response body"');
    return body;
  }
  const fetch = vi.fn(async (url: string | URL, init: { body?: string; redirect: string; headers: Record<string, string> }) => {
    expect(init.redirect).toBe('error');
    if (String(url).startsWith('https://github-oidc.test/token')) {
      tokenUrls.push(String(url));
      return { ok: true, json: () => json('identity', { value: options.invalidIdentity ? '' : 'signed-secret-token' }) };
    }
    expect(String(url)).toBe('https://deploy.example.org/api/v1/integrations/github-release');
    expect(init.headers.Authorization).toBe('Bearer signed-secret-token');
    const body = JSON.parse(init.body!);
    expect(Object.keys(body)).toEqual(['action']);
    actions.push(body.action);
    const next = states.shift();
    if (next instanceof Error) throw next;
    if (!next) throw new Error('unexpected retry');
    return {
      ok: !options.apiFailure,
      status: options.apiFailure ? 503 : 200,
      json: () => json('gateway', {
        code: options.apiFailure ? 503 : 0,
        data: { workflowRunId: '123', ...next },
        message: options.apiFailure ? 'untrusted response body' : '',
      }),
    };
  });
  const run = () => runInNewContext(`(async () => { ${source} })()`, {
    fetch, URL, AbortSignal, appendFileSync: summary,
    delay: async () => { now += options.delayMs ?? 15_000; },
    Date: { now: () => now }, console: { log: logs },
    process: {
      env: {
        GITHUB_REPOSITORY_OWNER: 'team',
        HACHIME_CENTRAL_REPOSITORY: 'team/central-site',
        HACHIME_ADMIN_ORIGIN: 'https://deploy.example.org',
        ACTIONS_ID_TOKEN_REQUEST_URL: 'https://github-oidc.test/token?existing=1',
        ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'runner-secret',
        GITHUB_STEP_SUMMARY: '/summary',
        GITHUB_SHA: 'a'.repeat(40),
        ...options.env,
      },
      exit: (code: number) => { throw new Error(`exit:${code}`); },
    },
  });
  return { run, actions, tokenUrls, summary, logs, fetch };
}

describe('source candidate release template', () => {
  it('only handles main push/manual with OIDC and no checkout or publishing secrets', () => {
    const text = workflow();
    expect(text).toMatch(/push:\n\s+branches: \[main\]/);
    expect(text).toContain('workflow_dispatch:');
    expect(text).toContain("github.ref == 'refs/heads/main'");
    expect(text).toContain('github.event.repository.fork == false');
    expect(text).toContain('vars.HACHIME_CENTRAL_REPOSITORY');
    expect(text).toContain('vars.HACHIME_ADMIN_ORIGIN');
    expect(text).not.toMatch(/acme-labs|mofu-api|hachime\.example\.cn/);
    expect(text).toContain('id-token: write');
    expect(text).toContain('contents: read');
    expect(text).not.toMatch(/secrets\.|actions\/checkout|inputs:|pull_request:|continue-on-error/);
    expect(text).toContain('timeout-minutes: 45');
    expect(text).toContain('cancel-in-progress: false');
    for (const line of text.match(/^\s+uses:.*$/gm) ?? []) expect(line).toMatch(/@[a-f0-9]{40}$/);
  });
  it.each([
    { HACHIME_ADMIN_ORIGIN: '' },
    { HACHIME_ADMIN_ORIGIN: 'http://deploy.example.org' },
    { HACHIME_ADMIN_ORIGIN: 'https://user:private@deploy.example.org' },
    { HACHIME_ADMIN_ORIGIN: 'https://deploy.example.org/unexpected' },
    { HACHIME_CENTRAL_REPOSITORY: '' },
    { HACHIME_CENTRAL_REPOSITORY: 'someone/central-site' },
    { HACHIME_CENTRAL_REPOSITORY: 'team/central-site/path' },
  ])('validates operator settings before requesting a job identity', async env => {
    const state = execution([], { env });
    await expect(state.run()).rejects.toThrow(/HACHIME_/);
    expect(state.fetch).not.toHaveBeenCalled();
  });
  it.each(['identity', 'gateway'] as const)('redacts malformed %s payloads', async malformed => {
    const state = execution([{ state: 'busy' }], { malformed });
    await expect(state.run()).rejects.toThrow(malformed === 'identity' ? 'Missing GitHub identity' : 'Hachime start failed');
    expect(state.actions).toEqual(malformed === 'identity' ? [] : ['start']);
  });
  it('uses a configured OIDC audience and never prints gateway responses', async () => {
    const state = execution([{ state: 'busy' }], {
      apiFailure: true, env: { HACHIME_GITHUB_RELEASE_AUDIENCE: 'custom-deploy' },
    });
    await expect(state.run()).rejects.toThrow('Hachime start failed (503)');
    expect(new URL(state.tokenUrls[0]).searchParams.get('audience')).toBe('custom-deploy');
    expect(JSON.stringify(state.logs.mock.calls)).not.toContain('untrusted response body');
    expect(state.actions).toEqual(['start']);
  });
  it('rejects changed run identity while polling', async () => {
    const state = execution([
      { state: 'queued', workflowUrl: runUrl },
      { state: 'completed', workflowRunId: '124', workflowUrl: runUrl.replace('123', '124'), conclusion: 'success' },
    ]);
    await expect(state.run()).rejects.toThrow('Invalid central workflow URL');
    expect(state.actions).toEqual(['start', 'status']);
  });
  it('retries explicit busy, then polls status and only succeeds after completed success', async () => {
    const state = execution([{ state: 'busy' }, { state: 'queued', workflowUrl: runUrl }, { state: 'in_progress', workflowUrl: runUrl }, { state: 'completed', conclusion: 'success', workflowUrl: runUrl }]);
    await expect(state.run()).rejects.toThrow('exit:0');
    expect(state.actions).toEqual(['start', 'start', 'status', 'status']);
    expect(state.tokenUrls).toHaveLength(4);
    expect(state.tokenUrls.every(url => new URL(url).searchParams.get('audience') === 'https://deploy.example.org/github-release')).toBe(true);
    const summary = state.summary.mock.calls.map(call => call[1]).join('');
    expect(summary).toContain('a'.repeat(40));
    expect(summary).toContain(runUrl);
    expect(summary).toContain('does not by itself confirm production activation');
    expect(JSON.stringify(state.logs.mock.calls)).not.toContain('signed-secret-token');
  });
  it.each(['failure', 'cancelled', 'timed_out', 'skipped', ''])('does not turn completed %s into success', async conclusion => {
    const state = execution([{ state: 'completed', conclusion, workflowUrl: runUrl }]);
    await expect(state.run()).rejects.toThrow('Central build ended:');
    expect(state.actions).toEqual(['start']);
  });
  it('does not blindly retry transport uncertainty or an explicit API error', async () => {
    for (const state of [execution([new Error('connection lost')]), execution([{ state: 'busy' }], { apiFailure: true })]) {
      await expect(state.run()).rejects.toThrow();
      expect(state.actions).toEqual(['start']);
    }
  });
  it('fails visibly at the deadline even if the central job remains in progress', async () => {
    const state = execution([{ state: 'in_progress', workflowUrl: runUrl }], { delayMs: 40 * 60_000 });
    await expect(state.run()).rejects.toThrow('Timed out waiting for Hachime');
    expect(state.actions).toEqual(['start']);
  });
  it('rejects missing identity and untrusted workflow links', async () => {
    const missing = execution([], { invalidIdentity: true });
    await expect(missing.run()).rejects.toThrow('Missing GitHub identity');
    expect(missing.actions).toEqual([]);
    const foreign = execution([{ state: 'queued', workflowUrl: 'https://attacker.example/run' }]);
    await expect(foreign.run()).rejects.toThrow('Invalid central workflow URL');
  });
});
