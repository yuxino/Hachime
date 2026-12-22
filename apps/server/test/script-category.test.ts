import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ScriptLibrary } from '../src/entities/script-library.entity';
import { ScriptCategoryStore } from '../src/storage/script-category-store';
import {
  normalizeScriptCategory,
  suggestScriptCategory,
} from '../src/utils/script-category';

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function script(id: number, name: string, description: string): ScriptLibrary {
  return {
    id,
    name,
    description,
    scriptContent: '<script></script>',
    scriptVariables: [],
    defaultInjectPosition: 'head-end',
    defaultEnabled: false,
    isPublic: true,
    createdAt: new Date(),
    updatedAt: new Date(),
    category: '',
  };
}

describe('script categories', () => {
  it('suggests useful built-in categories without making them an enum', () => {
    expect(suggestScriptCategory({ name: 'Microsoft Clarity' })).toBe('监控');
    expect(suggestScriptCategory({ description: '客服聊天挂件' })).toBe('体验');
    expect(suggestScriptCategory({ name: 'Custom snippet' })).toBe('其他');
    expect(normalizeScriptCategory('  自定义  ')).toBe('自定义');
  });

  it('persists auto-classified and manually edited categories across store instances', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'mofu-script-categories-'));
    temporaryDirectories.push(directory);
    const path = join(directory, 'categories.json');
    const firstStore = new ScriptCategoryStore(path);
    const scripts = [script(1, 'Microsoft Clarity', '站点统计'), script(2, 'Help widget', '客服')];

    await firstStore.hydrate(scripts);
    expect(scripts.map((item) => item.category)).toEqual(['监控', '体验']);
    await firstStore.set(2, '自定义');

    const secondStore = new ScriptCategoryStore(path);
    const reloaded = [script(1, 'Renamed', ''), script(2, 'Renamed too', '')];
    await secondStore.hydrate(reloaded);
    expect(reloaded.map((item) => item.category)).toEqual(['监控', '自定义']);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({
      version: 1,
      categories: { '1': '监控', '2': '自定义' },
    });
  });
});
