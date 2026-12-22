import { describe, expect, it } from 'vitest';
import { getProjectScriptTarget } from './project-script-target';

describe('getProjectScriptTarget', () => {
  it('uses the project carried by the edited config', () => {
    expect(getProjectScriptTarget({ project: 'project-b' })).toBe('project-b');
  });

  it('normalizes the config project and refuses an ambiguous empty target', () => {
    expect(getProjectScriptTarget({ project: '  project-b  ' })).toBe('project-b');
    expect(() => getProjectScriptTarget({ project: '   ' })).toThrow('脚本配置缺少目标项目');
  });
});
