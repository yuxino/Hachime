import { describe, expect, it } from 'vitest';
import { isVersionTag, parseReleaseRoute, releaseAt, releaseHint, releaseLabel, releaseRoute } from './release-identity';

describe('release identities', () => {
  it('keeps human labels independent from numeric mutations and routes', () => {
    const previewId = 'abcde0123456789abcdef012';
    const build = { version: 54, previewId, versionLabel: 'v2.0.0-beta+41' };
    expect(releaseLabel(build)).toBe('v2.0.0-beta+41');
    expect(releaseHint(build)).toBe('abcde01234');
    expect(releaseRoute(build)).toBe(previewId);
    expect(releaseLabel({ ...build, versionLabel: '' })).toBe('abcde01234');
    expect(releaseHint({ ...build, versionLabel: '<script>' })).toBeNull();
    expect(releaseLabel({ version: 7 })).toBe('v7');
    expect(releaseRoute({ version: 7 })).toBe(7);
  });

  it('does not reuse the live label for a different build', () => {
    const project = { currentVersion: 10, currentVersionLabel: 'stable', latestAvailableVersion: 12, latestAvailableLabel: 'rc' };
    expect(releaseLabel(releaseAt(12, project))).toBe('rc');
    expect(releaseLabel(releaseAt(11, project, { version: 10, versionLabel: 'stable' }))).toBe('v11');
  });

  it('accepts only whole positive legacy numbers or complete 24-character lowercase preview IDs', () => {
    const id = '012345678901234567890123';
    expect(parseReleaseRoute(id)).toBe(id);
    expect(parseReleaseRoute('42')).toBe(42);
    for (const invalid of ['0', 'NaN', '1.2', '9007199254740993', 'a'.repeat(23), 'B'.repeat(24), 'v2.7.0']) {
      expect(parseReleaseRoute(invalid)).toBeNull();
    }
  });

  it('keeps semantic tags and limits unsuitable labels', () => {
    for (const valid of ['v2.4.5', 'release/2.4.5-rc.1', '2026_冬', 'a'.repeat(48)]) expect(isVersionTag(valid)).toBe(true);
    for (const invalid of ['.invalid', 'a'.repeat(49), 'x\ny', 'a b']) expect(isVersionTag(invalid)).toBe(false);
  });
});
