import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLiveLogReporter } from '../src/live-log-reporter.js';

afterEach(() => {
  vi.restoreAllMocks();
});

function response(status = 200) {
  return Promise.resolve(new Response(null, { status }));
}

describe('live log reporter', () => {
  it('does not mirror a GitLab job even if the runner inherited GitHub variables', async () => {
    const fetchImpl = vi.fn();
    const consoleTarget = { log: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const reporter = createLiveLogReporter({
      env: {
        GITLAB_CI: 'true', GITHUB_REPOSITORY: 'org/site', GITHUB_RUN_ID: '100',
        HACHIME_API_BASE_URL: 'https://hachime.example.com/api/v1', HACHIME_RELEASE_TOKEN: 'publisher',
      },
      fetchImpl, consoleTarget,
    });
    reporter.install();
    consoleTarget.log('GitLab output');
    await reporter.close();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('mirrors scrubbed console output with the immutable GitHub run identity', async () => {
    const fetchMock = vi.fn().mockImplementation(() => response());
    const consoleTarget = {
      log: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    };
    const reporter = createLiveLogReporter({
      env: {
        GITHUB_REPOSITORY: 'acme-labs/mofu-api',
        GITHUB_RUN_ID: '991',
        GITHUB_RUN_ATTEMPT: '2',
        GITHUB_JOB: 'release',
        MOFU_API_BASE_URL: 'https://mofu-api.example.com/api/v1/',
        MOFU_RELEASE_TOKEN: 'release-token-that-must-be-scrubbed',
        OSS_ACCESS_KEY_SECRET: 'oss-secret-that-must-be-scrubbed',
      },
      fetchImpl: fetchMock,
      consoleTarget,
      debounceMs: 60_000,
    });

    reporter.install();
    consoleTarget.log('上传开始', 'release-token-that-must-be-scrubbed');
    consoleTarget.warn('OSS', 'oss-secret-that-must-be-scrubbed');
    await reporter.close();

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://mofu-api.example.com/api/v1/ci/live-logs');
    expect(new Headers(init.headers).get('Authorization')).toBe(
      'Bearer release-token-that-must-be-scrubbed',
    );
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({
      repository: 'acme-labs/mofu-api',
      workflowRunId: '991',
      streamId: '2:release',
      sequence: 2,
      truncated: false,
    });
    expect(body.content).toContain('上传开始 ***');
    expect(body.content).toContain('OSS ***');
    expect(body.content).not.toContain('must-be-scrubbed');
    expect(consoleTarget.log).not.toBe(consoleTarget.warn);
  });

  it('stays disabled outside GitHub Actions and never changes a release result', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error('offline'));
    const consoleTarget = { log: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const disabled = createLiveLogReporter({
      env: { MOFU_RELEASE_TOKEN: 'release-token-that-is-long-enough' },
      fetchImpl: fetchMock,
      consoleTarget,
    });
    disabled.install();
    consoleTarget.log('local output');
    await expect(disabled.close()).resolves.toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();

    const enabled = createLiveLogReporter({
      env: {
        GITHUB_REPOSITORY: 'acme-labs/mofu-api',
        GITHUB_RUN_ID: '991',
        MOFU_API_BASE_URL: 'https://mofu-api.example.com/api/v1',
        MOFU_RELEASE_TOKEN: 'release-token-that-is-long-enough',
      },
      fetchImpl: fetchMock,
      consoleTarget,
      debounceMs: 60_000,
    });
    enabled.install();
    consoleTarget.error('release still owns its result');
    await expect(enabled.close()).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});
