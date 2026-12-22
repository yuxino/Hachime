// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ScriptLibrary, ScriptProjectStatus } from '../../types';
import ScriptLibraryTable, { type ScriptLibrarySort } from './ScriptLibraryTable';
import type { ScriptLibraryFilter } from './ScriptLibraryRail';
import ScriptWorkspace from './ScriptWorkspace';
import ScriptRolloutBoard from './ScriptRolloutBoard';
import ScriptChangeReviewContent from './ScriptChangeReviewContent';
import ScriptDeleteImpact from './ScriptDeleteImpact';
import ScriptDefinitionInspector, { type ScriptDefinitionDraft } from './ScriptDefinitionInspector';
import { summarizeScriptImpact } from './script-impact';
const script: ScriptLibrary = { id: 1, name: 'Alpha', description: 'Stats', category: '监控', scriptContent: '', scriptVariables: [], defaultEnabled: false, defaultInjectPosition: 'head-end', createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-09-01T00:00:00Z' };
const scripts = [script, { ...script, id: 2, name: 'Beta', updatedAt: '2026-09-02T00:00:00Z' }];
const status: ScriptProjectStatus = { project: 'alpha', displayName: 'Alpha', liveDomain: null, defaultEnabled: false, effectiveEnabled: true, inherited: false, localConfigId: 1, localEnabled: true, localVariableValues: { id: 'saved' }, matchesDefault: false, hasVariableValues: true, defaultInjectPosition: 'head-end', customInjectPosition: 'body-end', effectiveInjectPosition: 'body-end' };
afterEach(cleanup);
describe('script operation flows', () => {
  it('sorts the table, searches, clears filters and opens the exact script scope', () => {
    const select = vi.fn();
    function Harness() {
      const [query, setQuery] = useState(''); const [sort, setSort] = useState<ScriptLibrarySort>('updated'); const [filter, setFilter] = useState<ScriptLibraryFilter>('all');
      return <ScriptLibraryTable scripts={scripts} query={query} sort={sort} filter={filter} onQueryChange={setQuery} onSortChange={setSort} onFilterChange={setFilter} onSelectScript={select} onCreateScript={vi.fn()} />;
    }
    render(<Harness />);
    expect(screen.getAllByRole('article')[0].textContent).toContain('Beta');
    fireEvent.change(screen.getByLabelText('脚本排序'), { target: { value: 'name' } });
    expect(screen.getAllByRole('article')[0].textContent).toContain('Alpha');
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Beta' } });
    expect(screen.getAllByRole('article')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: '查看 Beta 的生效范围' }));
    expect(select).toHaveBeenCalledWith(scripts[1], 'rollout');
    fireEvent.click(screen.getByRole('button', { name: '清除脚本搜索' }));
    expect(screen.getAllByRole('article')).toHaveLength(2);
  });
  it('keeps scripts visible and marks counts unknown when usage fails', () => {
    render(<ScriptLibraryTable scripts={scripts} filter="active" usageError="offline" onSelectScript={vi.fn()} onCreateScript={vi.fn()} />);
    expect(screen.getAllByRole('article')).toHaveLength(2);
    expect(screen.getAllByText('未知')).toHaveLength(4);
    expect(screen.getByRole('button', { name: '未启用' }).hasAttribute('disabled')).toBe(true);
  });
  it('collapses a category without losing its selectable heading', () => {
    render(<ScriptLibraryTable scripts={scripts} onSelectScript={vi.fn()} onCreateScript={vi.fn()} />);
    const category = screen.getByRole('button', { name: '监控，2 个脚本' });
    fireEvent.click(category);
    expect(screen.queryAllByRole('article')).toHaveLength(0);
    expect(category.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(category);
    expect(screen.getAllByRole('article')).toHaveLength(2);
  });
  it('switches editor surfaces while retaining the code and properties DOM', () => {
    render(<ScriptWorkspace title="Alpha" impact={summarizeScriptImpact([], [])} mode="content" content={<textarea aria-label="草稿代码" defaultValue="keep me" />} inspector={<input aria-label="参数键" />} rollout={null} onModeChange={vi.fn()} onReviewChanges={vi.fn()} />);
    const code = screen.getByLabelText('草稿代码');
    fireEvent.click(screen.getByRole('button', { name: '参数与规则' }));
    expect(screen.getByLabelText('草稿代码')).toBe(code);
    fireEvent.click(screen.getByRole('button', { name: '代码' }));
    expect((screen.getByLabelText('草稿代码') as HTMLTextAreaElement).value).toBe('keep me');
  });
  it('confirms which local values will be removed before restoring inheritance', () => {
    const restore = vi.fn();
    render(<ScriptRolloutBoard statuses={[status]} onToggleProject={vi.fn()} onConfigureProject={vi.fn()} onChangeInjectPosition={vi.fn()} onRestoreInheritance={restore} actionError={{ project: 'alpha', message: 'network failed' }} />);
    const row = screen.getByRole('article');
    fireEvent.click(within(row).getByRole('button', { name: '恢复继承' }));
    expect(restore).not.toHaveBeenCalled();
    expect(within(row).getByText(/删除本项目参数：id/)).toBeTruthy();
    fireEvent.click(within(row).getByRole('button', { name: '确认恢复继承' }));
    expect(restore).toHaveBeenCalledWith(status);
    expect(within(row).getByRole('alert').textContent).toContain('network failed');
  });
  it('explains code and project references before removing a parameter definition', () => {
    const remove = vi.fn();
    render(<ScriptDefinitionInspector draft={{ ...script, description: '', scriptContent: '<p>{{ id }}</p>', scriptVariables: [{ key: 'id', label: 'Site ID' }] }} defaultRuleAffectedProjectCount={0} variableDraft={{ key: '', label: '' }} variableUsage={{ usedKeys: ['id'], unusedKeys: [], undefinedKeys: [] }} projectStatuses={[status]} onDraftChange={vi.fn()} onVariableDraftChange={vi.fn()} onAddVariable={vi.fn()} onRemoveVariable={remove} onInsertVariable={vi.fn()} canDelete={false} onDelete={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: '移除变量 Site ID' }));
    expect(remove).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toContain('代码中引用 1 次');
    expect(screen.getByRole('alert').textContent).toContain('Alpha');
    fireEvent.click(screen.getByRole('button', { name: '移除定义' }));
    expect(remove).toHaveBeenCalledWith('id');
  });
  it('keeps new scripts disabled and allows changing the default after creation', () => {
    function Harness({ creating }: { creating: boolean }) {
      const [draft, setDraft] = useState<ScriptDefinitionDraft>({ ...script, description: '', scriptVariables: [] });
      return <ScriptDefinitionInspector draft={draft} creating={creating} defaultRuleAffectedProjectCount={0} variableDraft={{ key: '', label: '' }} variableUsage={{ usedKeys: [], unusedKeys: [], undefinedKeys: [] }} onDraftChange={setDraft} onVariableDraftChange={vi.fn()} onAddVariable={vi.fn()} onRemoveVariable={vi.fn()} onInsertVariable={vi.fn()} canDelete={!creating} onDelete={vi.fn()} />;
    }
    const view = render(<Harness creating />);
    const toggle = screen.getByRole('checkbox', { name: '继承项目默认启用' }) as HTMLInputElement;
    expect(toggle.disabled).toBe(true);
    expect(toggle.checked).toBe(false);
    expect(screen.getByText('创建后再设置生效范围。')).toBeTruthy();
    fireEvent.click(toggle);
    expect(toggle.checked).toBe(false);
    view.rerender(<Harness creating={false} />);
    expect(toggle.disabled).toBe(false);
    fireEvent.click(toggle);
    expect(toggle.checked).toBe(true);
  });
  it('keeps failed impact reads distinct from zero affected projects', () => {
    const definition = { ...script, description: '', scriptVariables: [] };
    render(<ScriptChangeReviewContent before={definition} after={definition} statuses={[]} error="offline" />);
    expect(screen.getByRole('alert').textContent).toContain('无法确认影响范围');
    expect(screen.queryByText(/0 个项目/)).toBeNull();
    cleanup();
    render(<ScriptDeleteImpact statuses={[]} error="offline" />);
    expect(screen.getByRole('alert').textContent).toContain('无法确认删除影响');
    expect(screen.queryByText(/当前没有启用/)).toBeNull();
  });
});
