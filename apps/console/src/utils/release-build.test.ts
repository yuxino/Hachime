import { describe, expect, it } from 'vitest';
import type { ReleaseBuild } from '../types';
import { isReleaseBuildPublishable } from './release-build';

function build(status: ReleaseBuild['status'], isCurrent = false): ReleaseBuild {
  return {
    id: 12,
    version: 12,
    status,
    createdAt: '2026-08-23T00:00:00.000Z',
    activatedAt: null,
    isCurrent,
  };
}

describe('isReleaseBuildPublishable', () => {
  it('accepts uploaded builds and historical active builds', () => {
    expect(isReleaseBuildPublishable(build('uploaded'))).toBe(true);
    expect(isReleaseBuildPublishable(build('active'))).toBe(true);
  });

  it('rejects the current build and unfinished or failed builds', () => {
    expect(isReleaseBuildPublishable(build('active', true))).toBe(false);
    expect(isReleaseBuildPublishable(build('pending'))).toBe(false);
    expect(isReleaseBuildPublishable(build('failed'))).toBe(false);
  });

  it('uses the caller current-version decision when it is more authoritative', () => {
    expect(isReleaseBuildPublishable(build('active'), true)).toBe(false);
    expect(isReleaseBuildPublishable(build('active', true), false)).toBe(true);
  });
});
