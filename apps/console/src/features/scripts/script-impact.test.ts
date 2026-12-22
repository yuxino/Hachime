import { describe, expect, it } from 'vitest';
import type { ScriptProjectStatus } from '../../types';
import {
  analyzeScriptVariableUsage,
  buildScriptRolloutRows,
  countProjectsAffectedByDefaultChange,
  getMissingScriptVariableKeys,
  summarizeScriptImpact,
} from './script-impact';

function createStatus(
  overrides: Partial<ScriptProjectStatus> & Pick<ScriptProjectStatus, 'project'>,
): ScriptProjectStatus {
  return {
    displayName: null,
    liveDomain: null,
    defaultEnabled: false,
    effectiveEnabled: false,
    inherited: true,
    localConfigId: null,
    localEnabled: null,
    localVariableValues: null,
    matchesDefault: true,
    hasVariableValues: false,
    defaultInjectPosition: 'head-end',
    customInjectPosition: null,
    effectiveInjectPosition: 'head-end',
    ...overrides,
  };
}

const variables = [
  { key: 'site_id', label: 'Site ID' },
  { key: 'region', label: 'Region' },
];

describe('script impact', () => {
  it('treats blank and absent values as missing', () => {
    expect(getMissingScriptVariableKeys(variables, { site_id: '  ', region: 'cn' })).toEqual([
      'site_id',
    ]);
    expect(getMissingScriptVariableKeys([], null)).toEqual([]);
  });

  it('builds rollout rows without treating disabled incomplete projects as attention items', () => {
    const rows = buildScriptRolloutRows(
      [
        createStatus({
          project: 'alpha',
          displayName: 'Alpha',
          defaultEnabled: true,
          effectiveEnabled: true,
          localVariableValues: { site_id: 'a', region: '' },
        }),
        createStatus({ project: 'beta' }),
        createStatus({
          project: 'gamma',
          effectiveEnabled: true,
          inherited: false,
          localConfigId: 12,
          localEnabled: true,
          matchesDefault: false,
          customInjectPosition: 'body-end',
          effectiveInjectPosition: 'body-end',
          localVariableValues: { site_id: 'g', region: 'us' },
          hasVariableValues: true,
        }),
      ],
      variables,
    );

    expect(rows[0]).toMatchObject({
      displayName: 'Alpha',
      source: 'inherited',
      missingVariableKeys: ['region'],
      needsAttention: true,
      canRestoreInheritance: false,
    });
    expect(rows[1]).toMatchObject({
      displayName: 'beta',
      parameterState: 'missing',
      needsAttention: false,
    });
    expect(rows[2]).toMatchObject({
      source: 'override',
      parameterState: 'complete',
      canRestoreInheritance: true,
    });
  });

  it('summarizes effective state, inheritance, overrides, and parameter attention', () => {
    const statuses = [
      createStatus({
        project: 'alpha',
        defaultEnabled: true,
        effectiveEnabled: true,
        localVariableValues: { site_id: 'a' },
        hasVariableValues: true,
      }),
      createStatus({ project: 'beta' }),
      createStatus({
        project: 'gamma',
        effectiveEnabled: true,
        inherited: false,
        localConfigId: 8,
        localEnabled: true,
        matchesDefault: false,
        localVariableValues: { site_id: 'g', region: 'us' },
        hasVariableValues: true,
      }),
    ];

    expect(summarizeScriptImpact(statuses, variables)).toEqual({
      totalProjectCount: 3,
      enabledProjectCount: 2,
      disabledProjectCount: 1,
      inheritedProjectCount: 2,
      overriddenProjectCount: 1,
      configuredParameterProjectCount: 2,
      missingParameterProjectCount: 1,
      affectedProjectCount: 2,
    });
  });

  it('counts only inherited projects whose effective value would change', () => {
    const statuses = [
      createStatus({ project: 'alpha' }),
      createStatus({ project: 'beta', inherited: false, localConfigId: 2 }),
      createStatus({
        project: 'gamma',
        defaultEnabled: true,
        effectiveEnabled: true,
      }),
    ];

    expect(countProjectsAffectedByDefaultChange(statuses, true)).toBe(1);
    expect(countProjectsAffectedByDefaultChange(statuses, false)).toBe(1);
  });

  it('finds undefined and unused placeholders without duplicates', () => {
    expect(
      analyzeScriptVariableUsage(
        '<script>{{ site_id }} {{unknown}} {{site_id}}</script>',
        variables,
      ),
    ).toEqual({
      usedKeys: ['site_id', 'unknown'],
      undefinedKeys: ['unknown'],
      unusedKeys: ['region'],
    });
  });
});
