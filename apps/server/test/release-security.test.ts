import { describe, expect, it } from 'vitest';
import {
  assertManagedReleasePrefix,
  buildManagedOssPrefix,
  buildReleasePrefixPublicUrl,
  deriveManagedReleaseStorage,
  normalizeReleaseProject,
  normalizeReleaseRequestKey,
  resolveReleasePublicUrl,
} from '../src/config/release';
import {
  createSignedCookieValue,
  verifySignedCookieValue,
} from '../src/utils/signed-cookie';
import { getProjectHtmlCacheHeaders } from '../src/utils/html-cache';
import {
  classifyActivateTransition,
  classifyFailTransition,
  classifyFinalizeTransition,
} from '../src/config/release-state';
import { buildManagedReleaseRequestConfig } from '../src/utils/managed-release-http';
import {
  DispatchCorrelationError,
  validateWorkflowDispatchRunDetails,
} from '../src/utils/github-workflow';

describe('managed release paths', () => {
  it('derives the prefix and public URL on the server', () => {
    const prefix = buildManagedOssPrefix('Mofu', 7);

    expect(prefix).toBe('fe-build/mofu/7/');
    expect(buildReleasePrefixPublicUrl(prefix, 'https://cdn.example.com/root/')).toBe(
      'https://cdn.example.com/root/fe-build/mofu/7/',
    );
  });

  it('does not use client-supplied storage paths or URLs', () => {
    const clientPayload = {
      ossPrefix: 'shared/',
      publicUrl: 'http://127.0.0.1:3000/private',
    };
    const derived = deriveManagedReleaseStorage('mofu', 4, {
      region: 'oss-cn-test',
      bucket: 'managed-bucket',
      endpoint: 'https://managed-bucket.oss-cn-test.aliyuncs.com',
      publicBaseUrl: 'https://cdn.example.com',
    });

    expect(derived.ossPrefix).toBe('fe-build/mofu/4/');
    expect(derived.publicUrl).toBe('https://cdn.example.com/fe-build/mofu/4/');
    expect(derived).not.toMatchObject(clientPayload);
  });

  it('rejects project names that could escape the managed prefix', () => {
    expect(() => normalizeReleaseProject('../shared')).toThrow('项目名');
    expect(() => normalizeReleaseProject('project/name')).toThrow('项目名');
  });

  it('accepts stable release idempotency keys and rejects unsafe input', () => {
    expect(normalizeReleaseRequestKey('github:acme-labs/mofu:123:1')).toBe(
      'github:acme-labs/mofu:123:1',
    );
    expect(() => normalizeReleaseRequestKey('../bad')).toThrow('幂等键');
  });

  it('rejects a prefix that belongs to another project or version', () => {
    expect(() => assertManagedReleasePrefix('mofu', 2, 'fe-build/other/2/')).toThrow(
      '不匹配',
    );
    expect(() => assertManagedReleasePrefix('mofu', 2, 'fe-build/mofu/3/')).toThrow(
      '不匹配',
    );
    expect(assertManagedReleasePrefix('mofu', 2, 'fe-build/mofu/2/')).toBe(
      'fe-build/mofu/2/',
    );
  });

  it('reads same-CDN legacy records without trusting a different origin', () => {
    expect(resolveReleasePublicUrl(
      { ossPrefix: 'legacy/mofu/v1/', publicUrl: 'https://cdn.example.com/legacy/mofu/v1/' },
      'https://cdn.example.com',
    )).toBe('https://cdn.example.com/legacy/mofu/v1/');
    expect(() => resolveReleasePublicUrl(
      { ossPrefix: 'legacy/mofu/v1/', publicUrl: 'http://127.0.0.1/private/' },
      'https://cdn.example.com',
    )).toThrow('需要先迁移');
  });

  it('preserves a validated historical URL even when its prefix already has the managed shape', () => {
    expect(resolveReleasePublicUrl(
      {
        ossPrefix: 'fe-build/mofu/1/',
        publicUrl: 'https://cdn.example.com/legacy/mofu/v1/',
      },
      'https://cdn.example.com',
    )).toBe('https://cdn.example.com/legacy/mofu/v1/');
  });
});

describe('managed release HTTP requests', () => {
  it('never follows redirects and treats redirect responses as errors', () => {
    const config = buildManagedReleaseRequestConfig({
      maxRedirects: 10,
      validateStatus: () => true,
    });

    expect(config.maxRedirects).toBe(0);
    expect(config.validateStatus?.(200)).toBe(true);
    expect(config.validateStatus?.(299)).toBe(true);
    expect(config.validateStatus?.(302)).toBe(false);
  });
});

describe('workflow dispatch correlation', () => {
  it('accepts only a run URL that matches the dispatched project and run id', () => {
    expect(validateWorkflowDispatchRunDetails({
      workflow_run_id: 123,
      run_url: 'https://api.github.com/repos/acme-labs/mofu/actions/runs/123',
      html_url: 'https://github.com/acme-labs/mofu/actions/runs/123',
    }, 'acme-labs', 'mofu')).toEqual({
      workflowRunId: 123,
      workflowUrl: 'https://github.com/acme-labs/mofu/actions/runs/123',
    });

    expect(() => validateWorkflowDispatchRunDetails({
      workflow_run_id: 123,
      html_url: 'https://github.com/acme-labs/other/actions/runs/123',
    }, 'acme-labs', 'mofu')).toThrow('不匹配');
    expect(() => validateWorkflowDispatchRunDetails(null, 'acme-labs', 'mofu')).toThrow(
      DispatchCorrelationError,
    );
    expect(() => validateWorkflowDispatchRunDetails({
      workflow_run_id: '123',
      html_url: 'https://github.com/acme-labs/mofu/actions/runs/123',
    }, 'acme-labs', 'mofu')).toThrow(DispatchCorrelationError);
  });
});

describe('signed auth-gate cookie', () => {
  const secret = 'a-cookie-signing-secret-that-is-long-enough';
  const now = 1_700_000_000_000;

  it('accepts an untampered, unexpired cookie', () => {
    const value = createSignedCookieValue(secret, 3600, now);
    expect(verifySignedCookieValue(value, secret, now + 30_000)).toBe(true);
  });

  it('rejects tampering and expiration', () => {
    const value = createSignedCookieValue(secret, 60, now);
    const tampered = `${value.slice(0, -1)}${value.endsWith('a') ? 'b' : 'a'}`;

    expect(verifySignedCookieValue(tampered, secret, now + 1_000)).toBe(false);
    expect(verifySignedCookieValue(value, secret, now + 61_000)).toBe(false);
  });
});

describe('protected HTML caching', () => {
  it('prevents shared or browser caching for passcode projects', () => {
    expect(getProjectHtmlCacheHeaders(true)).toEqual({
      'Cache-Control': 'private, no-store, max-age=0',
      Pragma: 'no-cache',
    });
    expect(getProjectHtmlCacheHeaders(false)).toEqual({
      'Cache-Control': 'public, max-age=60',
    });
  });
});

describe('release state transitions', () => {
  it('stages a staged build and activates an immediate build', () => {
    const staged = {
      status: 'pending' as const,
      isCurrent: false,
      activationModeSnapshot: 'stage' as const,
    };
    const immediate = {
      status: 'pending' as const,
      isCurrent: false,
      activationModeSnapshot: 'immediate' as const,
    };

    expect(classifyFinalizeTransition(staged)).toBe('stage');
    expect(classifyFinalizeTransition(immediate)).toBe('activate');
  });

  it('makes staged uploads and promoted builds idempotent without weakening fail rules', () => {
    const uploaded = {
      status: 'uploaded' as const,
      isCurrent: false,
      activationModeSnapshot: 'stage' as const,
    };
    const promoted = {
      status: 'active' as const,
      isCurrent: true,
      activationModeSnapshot: 'stage' as const,
    };

    expect(classifyFinalizeTransition(uploaded)).toBe('idempotent');
    expect(classifyFinalizeTransition(promoted)).toBe('idempotent');
    expect(() => classifyFailTransition({ status: 'active', isCurrent: true })).toThrow(
      '不允许标记失败',
    );
  });

  it('allows failure only from pending and activation only from uploaded', () => {
    expect(classifyFailTransition({ status: 'pending', isCurrent: false })).toBe('transition');
    expect(classifyFailTransition({ status: 'failed', isCurrent: false })).toBe('idempotent');
    expect(classifyActivateTransition({ status: 'uploaded', isCurrent: false })).toBe('transition');
    expect(classifyActivateTransition({ status: 'active', isCurrent: false })).toBe('transition');
    expect(classifyActivateTransition({ status: 'active', isCurrent: true })).toBe('idempotent');
    expect(() => classifyActivateTransition({ status: 'pending', isCurrent: false })).toThrow(
      '不允许切换上线',
    );
  });
});
