import { describe, expect, it } from 'vitest';
import type { ScriptLibrary } from '../../types';
import {
  groupScriptsByCategory,
  listScriptCategories,
  normalizeScriptCategory,
  suggestScriptCategory,
} from './script-category';

function script(id: number, name: string, category: string): ScriptLibrary {
  return {
    id,
    name,
    category,
    description: null,
    scriptContent: '<script></script>',
    scriptVariables: [],
    defaultInjectPosition: 'head-end',
    defaultEnabled: false,
    createdAt: '',
    updatedAt: '',
  };
}

describe('script category helpers', () => {
  it('suggests categories from script metadata and content', () => {
    expect(suggestScriptCategory({ name: 'Microsoft Clarity', description: null, scriptContent: '' })).toBe('监控');
    expect(suggestScriptCategory({ name: 'Help', description: '客服聊天', scriptContent: '' })).toBe('体验');
    expect(normalizeScriptCategory('')).toBe('其他');
  });

  it('groups built-in categories in a stable useful order', () => {
    const scripts = [script(1, 'B', '自定义'), script(2, 'A', '体验'), script(3, 'C', '监控')];
    expect(listScriptCategories(scripts)).toEqual(['监控', '体验', '自定义']);
    expect(groupScriptsByCategory(scripts).map((group) => group.category)).toEqual(['监控', '体验', '自定义']);
  });
});
