import { describe, expect, it } from 'vitest';
import { getProjectListReturnPath, getProjectNavigationState } from './project-navigation';

describe('project list return context', () => {
  it('carries the exact list query through project routes without copying unrelated dialog state', () => {
    const path = '/projects?q=Preview&status=attention&sort=name&page=2';
    const state = getProjectNavigationState({ pathname: '/projects', search: path.slice('/projects'.length), state: { mofuCiActivity: 'unrelated' } });
    expect(getProjectListReturnPath(state)).toBe(path);
    expect(getProjectNavigationState({ pathname: '/projects/preview/versions/4', search: '', state })).toEqual(state);
    expect(state).not.toHaveProperty('mofuCiActivity');
  });

  it.each([null, {}, { mofuProjectListReturnTo: '/projects-other' }, { mofuProjectListReturnTo: '//example.com/projects' }, { mofuProjectListReturnTo: 'https://example.com/projects' }, { mofuProjectListReturnTo: '/projects/preview' }, { mofuProjectListReturnTo: '/projects?x=1#section' }, { mofuProjectListReturnTo: '/projects?x=1\n' }, { mofuProjectListReturnTo: 7 }])('falls back to the list for invalid context %j', state => {
    expect(getProjectListReturnPath(state)).toBe('/projects');
  });
});
