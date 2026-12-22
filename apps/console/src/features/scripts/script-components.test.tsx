import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ScriptLibrary, ScriptProjectStatus } from '../../types';
import ScriptLibraryRail from './ScriptLibraryRail';
import ScriptRolloutBoard from './ScriptRolloutBoard';
import ScriptWorkspace from './ScriptWorkspace';
import { summarizeScriptImpact } from './script-impact';

const script: ScriptLibrary = {
  id: 7,
  name: 'Analytics',
  description: '站点统计脚本',
  category: '监控',
  scriptContent: '<script>{{site_id}}</script>',
  scriptVariables: [{ key: 'site_id', label: 'Site ID' }],
  defaultInjectPosition: 'head-end',
  defaultEnabled: false,
  createdAt: '2026-08-23T00:00:00.000Z',
  updatedAt: '2026-08-23T01:00:00.000Z',
};

const statuses: ScriptProjectStatus[] = [
  {
    project: 'alpha',
    displayName: 'Alpha',
    liveDomain: 'alpha.example.com',
    defaultEnabled: true,
    effectiveEnabled: true,
    inherited: true,
    localConfigId: null,
    localEnabled: null,
    localVariableValues: null,
    matchesDefault: true,
    hasVariableValues: false,
    defaultInjectPosition: 'head-end',
    customInjectPosition: null,
    effectiveInjectPosition: 'head-end',
  },
  {
    project: 'beta',
    displayName: 'Beta',
    liveDomain: null,
    defaultEnabled: false,
    effectiveEnabled: true,
    inherited: false,
    localConfigId: 19,
    localEnabled: true,
    localVariableValues: { site_id: 'beta-01' },
    matchesDefault: false,
    hasVariableValues: true,
    defaultInjectPosition: 'head-end',
    customInjectPosition: 'body-end',
    effectiveInjectPosition: 'body-end',
  },
];

describe('script workspace components', () => {
  it('renders a compact, selectable library directory', () => {
    const html = renderToStaticMarkup(
      <ScriptLibraryRail
        scripts={[script]}
        usageSummaries={[
          {
            scriptId: 7,
            enabledProjectCount: 2,
            disabledProjectCount: 1,
            totalProjectCount: 3,
            overriddenProjectCount: 1,
          },
        ]}
        selectedScriptId={7}
        dirtyScriptId={7}
        onSelectScript={vi.fn()}
        onCreateScript={vi.fn()}
      />,
    );

    expect(html).toContain('aria-label="脚本目录"');
    expect(html).toContain('aria-current="page"');
    expect(html).toContain('监控');
    expect(html).toContain('2 个项目启用');
    expect(html).toContain('1 个覆盖');
  });

  it('exposes effective state, source, position, parameter attention, and reset actions', () => {
    const html = renderToStaticMarkup(
      <ScriptRolloutBoard
        statuses={statuses}
        variableDefinitions={script.scriptVariables}
        onToggleProject={vi.fn()}
        onConfigureProject={vi.fn()}
        onChangeInjectPosition={vi.fn()}
        onRestoreInheritance={vi.fn()}
      />,
    );

    expect(html).toContain('待填写 1 项');
    expect(html).toContain('项目覆盖');
    expect(html).toContain('body 末尾');
    expect(html).toContain('恢复继承');
    expect(html).toContain('aria-label="关闭 Beta 的脚本"');
  });

  it('keeps interface chrome neutral and light-only', () => {
    const impact = summarizeScriptImpact(statuses, script.scriptVariables);
    const html = renderToStaticMarkup(
      <ScriptWorkspace
        title={script.name}
        description={script.description}
        mode="content"
        impact={impact}
        dirty
        content={<div>内容工作面</div>}
        rollout={<div>投放工作面</div>}
        onModeChange={vi.fn()}
        onReviewChanges={vi.fn()}
      />,
    );

    expect(html).toContain('检查并应用');
    expect(html).toContain('aria-current="page"');
    expect(html).not.toMatch(/green|teal|emerald/i);
    expect(html).not.toMatch(/bg-black|bg-\[#080808\]|mofu-dark|vs-dark/i);
  });
});
