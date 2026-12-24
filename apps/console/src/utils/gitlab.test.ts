import { describe, expect, it } from 'vitest';
import { getGitLabRelease } from './gitlab';

const gitlab = {
  serverUrl: 'https://gitlab.example:8443/forge',
  repository: 'org/team/project-name',
  pipelineId: '9007199254740993123',
  ref: 'hotfix/test',
  sha: 'deadbeef'.repeat(5),
};

function release(overrides: Record<string, unknown> = {}) {
  return getGitLabRelease({
    deploySource: 'cli',
    buildInfo: { deploySource: 'gitlab', gitlab: { ...gitlab, ...overrides } },
  });
}

describe('GitLab release details', () => {
  it('uses exact self-managed project paths and keeps large identifiers as strings', () => {
    const url = 'https://gitlab.example:8443/forge/org/team/project-name';
    expect(release()).toMatchObject({
      projectUrl: url,
      pipelineUrl: url + '/-/pipelines/' + gitlab.pipelineId,
      branch: gitlab.ref,
      commit: gitlab.sha,
      commitUrl: url + '/-/commit/' + gitlab.sha,
    });
    expect(release({ serverUrl: 'http://forge.lan/' })?.projectUrl).toBe('http://forge.lan/org/team/project-name');
  });

  it('does not use GitLab fields in a GitHub release', () => {
    expect(getGitLabRelease({ deploySource: 'github', buildInfo: { gitlab } })).toBeNull();
  });

  it.each([
    { serverUrl: 'javascript:alert(1)' }, { serverUrl: 'https://user:token@git.example' },
    { serverUrl: 'https://git.example/../admin' }, { serverUrl: 'https://git.example/?token=secret' },
    { serverUrl: 'https://git.example/#fragment' }, { serverUrl: 'https://git.example\\@evil.test' },
    { repository: '../team/repo' }, { repository: 'group/%2e%2e/repo' }, { repository: 'org//repo' },
    { projectUrl: 'https://wrong.example/org/team/project-name' },
  ])('drops all links on invalid project metadata %o', (input) => {
    expect(release(input)).toMatchObject({ projectUrl: null, pipelineUrl: null, commitUrl: null });
  });

  it.each([
    { pipelineUrl: 'javascript:alert(1)' }, { pipelineUrl: 'https://wrong.example/-/pipelines/1' },
    { pipelineId: '1/../../settings' }, { pipelineId: null }, { pipelineId: 12 },
    { pipelineUrl: 'https://gitlab.example:8443/forge/org/team/project-name/-/pipelines/1' },
  ])('keeps the project but drops malformed pipeline metadata %o', (input) => {
    expect(release(input)?.pipelineUrl).toBeNull();
    expect(release(input)?.projectUrl).toBeTruthy();
  });
});
