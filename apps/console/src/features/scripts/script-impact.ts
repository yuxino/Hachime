import type {
  InjectPosition,
  ScriptProjectStatus,
  ScriptVariableDefinition,
} from '../../types';

type ScriptParameterState = 'not-required' | 'complete' | 'missing';

type ScriptRolloutSource = 'inherited' | 'override';

export interface ScriptRolloutRow {
  status: ScriptProjectStatus;
  project: string;
  displayName: string;
  effectiveEnabled: boolean;
  source: ScriptRolloutSource;
  effectiveInjectPosition: InjectPosition;
  missingVariableKeys: string[];
  parameterState: ScriptParameterState;
  canRestoreInheritance: boolean;
  needsAttention: boolean;
}

export interface ScriptImpactSummary {
  totalProjectCount: number;
  enabledProjectCount: number;
  disabledProjectCount: number;
  inheritedProjectCount: number;
  overriddenProjectCount: number;
  configuredParameterProjectCount: number;
  missingParameterProjectCount: number;
  affectedProjectCount: number;
}

export interface ScriptVariableUsage {
  usedKeys: string[];
  undefinedKeys: string[];
  unusedKeys: string[];
}

function unique(values: readonly string[]) {
  return [...new Set(values)];
}

export function getMissingScriptVariableKeys(
  definitions: readonly ScriptVariableDefinition[] | null | undefined,
  values: Readonly<Record<string, string>> | null | undefined,
) {
  return (definitions || [])
    .map((definition) => definition.key)
    .filter((key) => !(values?.[key] || '').trim());
}

function getScriptParameterState(
  definitions: readonly ScriptVariableDefinition[] | null | undefined,
  values: Readonly<Record<string, string>> | null | undefined,
): ScriptParameterState {
  if (!definitions?.length) {
    return 'not-required';
  }

  return getMissingScriptVariableKeys(definitions, values).length > 0 ? 'missing' : 'complete';
}

export function buildScriptRolloutRows(
  statuses: readonly ScriptProjectStatus[],
  definitions: readonly ScriptVariableDefinition[] | null | undefined,
): ScriptRolloutRow[] {
  return statuses.map((status) => {
    const missingVariableKeys = getMissingScriptVariableKeys(definitions, status.localVariableValues);
    const parameterState = getScriptParameterState(definitions, status.localVariableValues);

    return {
      status,
      project: status.project,
      displayName: status.displayName?.trim() || status.project,
      effectiveEnabled: status.effectiveEnabled,
      source: status.inherited ? 'inherited' : 'override',
      effectiveInjectPosition: status.effectiveInjectPosition,
      missingVariableKeys,
      parameterState,
      canRestoreInheritance: !status.inherited && status.localConfigId != null,
      needsAttention: status.effectiveEnabled && parameterState === 'missing',
    };
  });
}

export function summarizeScriptImpact(
  statuses: readonly ScriptProjectStatus[],
  definitions: readonly ScriptVariableDefinition[] | null | undefined,
): ScriptImpactSummary {
  const rows = buildScriptRolloutRows(statuses, definitions);

  return rows.reduce<ScriptImpactSummary>(
    (summary, row) => {
      if (row.effectiveEnabled) {
        summary.enabledProjectCount += 1;
      } else {
        summary.disabledProjectCount += 1;
      }

      if (row.source === 'inherited') {
        summary.inheritedProjectCount += 1;
      } else {
        summary.overriddenProjectCount += 1;
      }

      if (row.status.hasVariableValues) {
        summary.configuredParameterProjectCount += 1;
      }

      if (row.needsAttention) {
        summary.missingParameterProjectCount += 1;
      }

      return summary;
    },
    {
      totalProjectCount: rows.length,
      enabledProjectCount: 0,
      disabledProjectCount: 0,
      inheritedProjectCount: 0,
      overriddenProjectCount: 0,
      configuredParameterProjectCount: 0,
      missingParameterProjectCount: 0,
      affectedProjectCount: rows.filter((row) => row.effectiveEnabled).length,
    },
  );
}

export function countProjectsAffectedByDefaultChange(
  statuses: readonly ScriptProjectStatus[],
  nextDefaultEnabled: boolean,
) {
  return statuses.filter(
    (status) => status.inherited && status.effectiveEnabled !== nextDefaultEnabled,
  ).length;
}

export function analyzeScriptVariableUsage(
  scriptContent: string,
  definitions: readonly ScriptVariableDefinition[] | null | undefined,
): ScriptVariableUsage {
  const declaredKeys = unique((definitions || []).map((definition) => definition.key));
  const usedKeys = unique(
    [...scriptContent.matchAll(/{{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*}}/g)].map(
      (match) => match[1],
    ),
  );
  const declaredKeySet = new Set(declaredKeys);
  const usedKeySet = new Set(usedKeys);

  return {
    usedKeys,
    undefinedKeys: usedKeys.filter((key) => !declaredKeySet.has(key)),
    unusedKeys: declaredKeys.filter((key) => !usedKeySet.has(key)),
  };
}

export function formatInjectPosition(position: InjectPosition) {
  switch (position) {
    case 'head-start':
      return 'head 开头';
    case 'head-end':
      return 'head 末尾';
    case 'body-start':
      return 'body 开头';
    case 'body-end':
      return 'body 末尾';
  }
}
