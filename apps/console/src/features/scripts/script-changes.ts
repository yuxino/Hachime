import type { ScriptProjectStatus } from '../../types';
import type { ScriptDefinitionDraft } from './ScriptDefinitionInspector';
import { formatInjectPosition, getMissingScriptVariableKeys } from './script-impact';

export type ScriptLineChange = { kind: 'same' | 'removed' | 'added'; text: string; beforeLine?: number; afterLine?: number };
export function diffScriptLines(before: string, after: string): ScriptLineChange[] {
  const left = before ? before.split('\n') : [];
  const right = after ? after.split('\n') : [];
  let prefix = 0;
  while (prefix < left.length && prefix < right.length && left[prefix] === right[prefix]) prefix += 1;
  let suffix = 0;
  while (suffix < left.length - prefix && suffix < right.length - prefix && left[left.length - 1 - suffix] === right[right.length - 1 - suffix]) suffix += 1;
  const a = left.slice(prefix, left.length - suffix);
  const b = right.slice(prefix, right.length - suffix);
  const result: ScriptLineChange[] = left.slice(0, prefix).map((text, i) => ({ kind: 'same', text, beforeLine: i + 1, afterLine: i + 1 }));
  // Bound the comparison work for pasted/minified scripts. Large replacements still show every changed line.
  if (a.length * b.length > 250_000) {
    result.push(...a.map((text, i): ScriptLineChange => ({ kind: 'removed', text, beforeLine: prefix + i + 1 })), ...b.map((text, i): ScriptLineChange => ({ kind: 'added', text, afterLine: prefix + i + 1 })));
  } else {
    const matrix = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
    for (let i = a.length - 1; i >= 0; i -= 1) for (let j = b.length - 1; j >= 0; j -= 1) matrix[i][j] = a[i] === b[j] ? 1 + matrix[i + 1][j + 1] : Math.max(matrix[i + 1][j], matrix[i][j + 1]);
    let i = 0, j = 0;
    while (i < a.length || j < b.length) {
      if (i < a.length && j < b.length && a[i] === b[j]) { result.push({ kind: 'same', text: a[i], beforeLine: prefix + i + 1, afterLine: prefix + j + 1 }); i += 1; j += 1; }
      else if (i < a.length && (j === b.length || matrix[i + 1][j] >= matrix[i][j + 1])) { result.push({ kind: 'removed', text: a[i], beforeLine: prefix + i + 1 }); i += 1; }
      else { result.push({ kind: 'added', text: b[j], afterLine: prefix + j + 1 }); j += 1; }
    }
  }
  result.push(...left.slice(left.length - suffix).map((text, i): ScriptLineChange => ({ kind: 'same', text, beforeLine: left.length - suffix + i + 1, afterLine: right.length - suffix + i + 1 })));
  return result;
}
export function getScriptFieldChanges(before: ScriptDefinitionDraft, after: ScriptDefinitionDraft) {
  return [
    { label: '名称', before: before.name, after: after.name },
    { label: '用途说明', before: before.description || '未填写', after: after.description || '未填写' },
    { label: '分类', before: before.category, after: after.category },
    { label: '默认启用', before: before.defaultEnabled ? '启用' : '关闭', after: after.defaultEnabled ? '启用' : '关闭' },
    { label: '默认注入位置', before: formatInjectPosition(before.defaultInjectPosition), after: formatInjectPosition(after.defaultInjectPosition) },
    { label: '参数定义', before: before.scriptVariables.map((variable) => `${variable.key}（${variable.label}）`).join('、') || '无', after: after.scriptVariables.map((variable) => `${variable.key}（${variable.label}）`).join('、') || '无' },
  ].filter((field) => field.before !== field.after);
}
export function getScriptAffectedProjects(before: ScriptDefinitionDraft, after: ScriptDefinitionDraft, statuses: readonly ScriptProjectStatus[]) {
  return statuses.flatMap((status) => {
    const reasons: string[] = [];
    const nextEnabled = status.localEnabled == null ? after.defaultEnabled : status.localEnabled;
    if (nextEnabled !== status.effectiveEnabled) reasons.push(`${status.effectiveEnabled ? '启用' : '关闭'} → ${nextEnabled ? '启用' : '关闭'}`);
    if (before.scriptContent !== after.scriptContent && (status.effectiveEnabled || nextEnabled)) reasons.push('共享内容更新');
    if (before.defaultInjectPosition !== after.defaultInjectPosition && !status.customInjectPosition) reasons.push(`注入位置：${formatInjectPosition(before.defaultInjectPosition)} → ${formatInjectPosition(after.defaultInjectPosition)}`);
    const missing = nextEnabled ? getMissingScriptVariableKeys(after.scriptVariables, status.localVariableValues) : [];
    const oldMissing = status.effectiveEnabled ? getMissingScriptVariableKeys(before.scriptVariables, status.localVariableValues) : [];
    const newMissing = missing.filter((key) => !oldMissing.includes(key));
    if (newMissing.length) reasons.push(`新增待填参数：${newMissing.join('、')}`);
    const removed = before.scriptVariables.filter((variable) => !after.scriptVariables.some((next) => next.key === variable.key) && !!status.localVariableValues?.[variable.key]);
    if (removed.length) reasons.push(`已填参数不再被定义使用：${removed.map((variable) => variable.key).join('、')}`);
    return reasons.length ? [{ status, reasons, nextEnabled, missing }] : [];
  });
}
