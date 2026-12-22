import type { CiTaskStep } from '../../types';
import { normalizeCiTaskState } from './ci-task';

export type NumberedLogLine = { number: number; text: string };

export function numberLogLines(content: string): NumberedLogLine[] {
  if (!content) return [];
  return content.replace(/\n$/, '').split('\n').map((text, index) => ({
    number: index + 1,
    text,
  }));
}

function logLineTimestamp(line: string): number | null {
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)(?:\s|$)/.exec(line);
  if (!match) return null;
  const value = Date.parse(match[1]);
  return Number.isFinite(value) ? value : null;
}

export function selectStepLogLines(
  content: string,
  step: CiTaskStep,
  steps: readonly CiTaskStep[],
  source: 'github' | 'runner',
): NumberedLogLine[] {
  const lines = numberLogLines(content);
  if (source === 'runner') {
    return ['in_progress', 'unknown'].includes(normalizeCiTaskState(step)) ? lines : [];
  }

  const startedAt = step.startedAt ? Date.parse(step.startedAt) : Number.NaN;
  if (!Number.isFinite(startedAt)) return steps.length === 1 ? lines : [];
  const nextStartedAt = steps
    .filter((candidate) => candidate.number > step.number && candidate.startedAt)
    .map((candidate) => Date.parse(candidate.startedAt!))
    .filter(Number.isFinite)
    .sort((left, right) => left - right)[0];
  const completedAt = step.completedAt ? Date.parse(step.completedAt) : Number.NaN;

  let lastTimestamp: number | null = null;
  return lines.filter((line) => {
    lastTimestamp = logLineTimestamp(line.text) ?? lastTimestamp;
    if (lastTimestamp === null || lastTimestamp < startedAt) return false;
    if (Number.isFinite(nextStartedAt) && lastTimestamp >= nextStartedAt) return false;
    if (!Number.isFinite(nextStartedAt) && Number.isFinite(completedAt) && lastTimestamp > completedAt) return false;
    return true;
  });
}
