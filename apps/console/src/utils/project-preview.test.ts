import { describe, expect, it } from 'vitest';
import { getProjectLivePage, getProjectPreview } from './project-preview';

const project = {
  currentVersion: 4, currentStatus: 'active' as const,
  currentVersionUrl: 'https://demo-v4.example.com/',
  latestAvailableVersion: 8, latestAvailableUrl: 'https://demo-v8.example.com/',
};

describe('project preview', () => {
  it('uses the newest available version even when production was rolled back', () => {
    expect(getProjectPreview(project)).toEqual({ href: project.latestAvailableUrl, version: 8 });
  });

  it('opens a first candidate before any version has gone live', () => {
    expect(getProjectPreview({ ...project, currentVersion: null, currentVersionUrl: null, currentStatus: null })?.version).toBe(8);
  });

  it('does not invent a destination when no version is available', () => {
    expect(getProjectPreview({ ...project, latestAvailableVersion: null, latestAvailableUrl: null })).toBeNull();
  });

  it('falls back to the online version only when the older API has no availability fields', () => {
    const { currentVersion, currentStatus, currentVersionUrl } = project;
    expect(getProjectPreview({ currentVersion, currentStatus, currentVersionUrl })).toEqual({ href: currentVersionUrl, version: 4 });
    expect(getProjectPreview({ currentVersion, currentStatus: 'pending', currentVersionUrl })).toBeNull();
  });

  it.each(['javascript:alert(1)', '/relative', 'https://user:pass@example.com', 'invalid'])('rejects an unusable URL: %s', (latestAvailableUrl) => {
    expect(getProjectPreview({ ...project, latestAvailableUrl })).toBeNull();
  });
});

describe('project live domain', () => {
  const online = { liveUrl: 'https://demo.example.com:8443', currentVersion: 4, currentStatus: 'active' as const };

  it('returns the canonical live URL and its actual host independently of the newest version', () => {
    expect(getProjectLivePage(online)).toEqual({ href: 'https://demo.example.com:8443/', domain: 'demo.example.com:8443' });
    expect(getProjectPreview(project)?.href).toBe('https://demo-v8.example.com/');
  });

  it.each([null, 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])('requires a real positive integer production version: %s', currentVersion => {
    expect(getProjectLivePage({ ...online, currentVersion })).toBeNull();
  });

  it.each([null, 'pending', 'failed', 'uploaded'] as const)('does not label %s as an active online site', currentStatus => {
    expect(getProjectLivePage({ ...online, currentStatus })).toBeNull();
  });

  it.each([null, '', 'javascript:alert(1)', '/relative', 'https://user:pass@example.com', 'ftp://example.com', 'invalid'])('rejects an unusable or unsafe live URL: %s', liveUrl => {
    expect(getProjectLivePage({ ...online, liveUrl })).toBeNull();
  });

  it('allows an explicit HTTP managed address', () => {
    expect(getProjectLivePage({ ...online, liveUrl: 'http://demo.example.com' })).toEqual({ href: 'http://demo.example.com/', domain: 'demo.example.com' });
  });

  it('excludes private environments from public website shortcuts', () => {
    const environment = { ...online, isEnvironment: true };
    expect(getProjectLivePage(environment)).toBeNull();
    expect(getProjectLivePage(environment, true)?.href).toBe('https://demo.example.com:8443/');
  });
});
