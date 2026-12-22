import type {
  AnalyticsDashboardFilters,
  AnalyticsDimension,
} from '../../types';
import { FILTER_KEYS } from './analytics-model';

export type ExplorationStep = {
  dimension: AnalyticsDimension | 'date';
  value: string;
};
export function parseExploration(search: string): ExplorationStep[] {
  try {
    const value: unknown = JSON.parse(
      new URLSearchParams(search).get('explore') || '[]',
    );
    if (!Array.isArray(value) || value.length > 12) return [];
    return value.filter(
      (step): step is ExplorationStep =>
        step &&
        (FILTER_KEYS.includes(step.dimension) ||
          (step.dimension === 'date' &&
            /^\d{4}-\d{2}-\d{2}$/.test(step.value) &&
            Number.isFinite(Date.parse(step.value)))) &&
        typeof step.value === 'string' &&
        step.value.length > 0 &&
        step.value.length <= 2048 &&
        !(step.dimension === 'project' && step.value.toLowerCase() === 'mofu'),
    );
  } catch {
    return [];
  }
}
export function explorationFilters(
  base: AnalyticsDashboardFilters,
  steps: ExplorationStep[],
): AnalyticsDashboardFilters {
  const scope = { ...base };
  for (const step of steps) {
    if (step.dimension === 'date') {
      scope.from = step.value;
      scope.to = step.value;
      continue;
    }
    if (step.dimension === 'country') {
      delete scope.region;
      delete scope.city;
    }
    if (step.dimension === 'region') delete scope.city;
    scope[step.dimension] = step.value;
  }
  return scope;
}
export function explorationSearch(search: string, steps: ExplorationStep[]) {
  const params = new URLSearchParams(search);
  if (steps.length) params.set('explore', JSON.stringify(steps));
  else params.delete('explore');
  return params.toString();
}
