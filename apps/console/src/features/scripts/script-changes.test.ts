import { describe, expect, it } from 'vitest';
import { diffScriptLines, getScriptAffectedProjects, getScriptFieldChanges } from './script-changes';
import type { ScriptDefinitionDraft } from './ScriptDefinitionInspector';
import type { ScriptProjectStatus } from '../../types';
const before: ScriptDefinitionDraft = { name: 'Metrics', description: '', category: '监控', scriptContent: '<script>old</script>', scriptVariables: [], defaultEnabled: false, defaultInjectPosition: 'head-end' };
const inherited: ScriptProjectStatus = { project: 'alpha', displayName: 'Alpha', liveDomain: null, defaultEnabled: false, effectiveEnabled: false, inherited: true, localConfigId: null, localEnabled: null, localVariableValues: null, matchesDefault: true, hasVariableValues: false, defaultInjectPosition: 'head-end', customInjectPosition: null, effectiveInjectPosition: 'head-end' };
describe('script changes', () => {
  it('retains common context and line numbers through insertions and deletions', () => {
    const lines = diffScriptLines('first\nold\nlast', 'first\nnew\nextra\nlast');
    expect(lines.filter((line) => line.kind !== 'added').map((line) => line.text).join('\n')).toBe('first\nold\nlast');
    expect(lines.filter((line) => line.kind !== 'removed').map((line) => line.text).join('\n')).toBe('first\nnew\nextra\nlast');
    expect(lines.at(-1)).toEqual({ kind: 'same', text: 'last', beforeLine: 3, afterLine: 4 });
  });
  it('shows full large replacements without unbounded comparison work', () => {
    const a = Array.from({ length: 600 }, (_, i) => `a-${i}`).join('\n');
    const b = Array.from({ length: 600 }, (_, i) => `b-${i}`).join('\n');
    const lines = diffScriptLines(a, b);
    expect(lines.filter((line) => line.kind === 'removed')).toHaveLength(600);
    expect(lines.filter((line) => line.kind === 'added')).toHaveLength(600);
  });
  it('includes newly enabled inherited projects and preserves explicit project overrides', () => {
    const disabledOverride = { ...inherited, project: 'beta', inherited: false, localConfigId: 7, localEnabled: false };
    const result = getScriptAffectedProjects(before, { ...before, defaultEnabled: true, scriptVariables: [{ key: 'id', label: 'ID' }] }, [inherited, disabledOverride]);
    expect(result).toHaveLength(1);
    expect(result[0].status.project).toBe('alpha');
    expect(result[0].reasons).toEqual(['关闭 → 启用', '新增待填参数：id']);
  });
  it('applies default positions independently of a local enabled override', () => {
    const enabledOverride = { ...inherited, inherited: false, localConfigId: 7, localEnabled: true, effectiveEnabled: true };
    const fixedPosition = { ...enabledOverride, project: 'beta', customInjectPosition: 'body-end' as const, effectiveInjectPosition: 'body-end' as const };
    expect(getScriptAffectedProjects(before, { ...before, defaultInjectPosition: 'head-start' }, [enabledOverride, fixedPosition]).map((item) => item.status.project)).toEqual(['alpha']);
  });
  it('reports removal of a parameter that a project has filled', () => {
    const withVariable = { ...before, scriptVariables: [{ key: 'id', label: 'ID' }] };
    const configured = { ...inherited, localConfigId: 3, localVariableValues: { id: 'value' } };
    expect(getScriptAffectedProjects(withVariable, before, [configured])[0].reasons).toEqual(['已填参数不再被定义使用：id']);
    expect(getScriptFieldChanges(withVariable, before)).toEqual([{ label: '参数定义', before: 'id（ID）', after: '无' }]);
  });
});
