import type { AnalyticsBreakdownMetric, AnalyticsDashboardFilters } from '../../types';
import { ApiError, getAnalyticsDashboard, getAnalyticsProjectTrends } from '../../utils/api';

// Refresh/cache the two reports together. Each response still has its own SQL snapshot.
export async function getAnalyticsSnapshot(
  filters: AnalyticsDashboardFilters,
  metric: AnalyticsBreakdownMetric,
  signal?: AbortSignal,
) {
  const [dashboard, trends] = await Promise.allSettled([
    getAnalyticsDashboard(filters, signal, metric),
    filters.project ? Promise.resolve(undefined) : getAnalyticsProjectTrends(filters, signal),
  ]);
  const errors = [dashboard, trends].flatMap((result) =>
    result.status === 'rejected' ? [result.reason as Error] : [],
  );
  const denied = errors.find((error) => error instanceof ApiError && [401, 403].includes(error.status));
  if (denied) throw denied;
  if (dashboard.status === 'rejected' && (trends.status === 'rejected' || !trends.value)) throw dashboard.reason;
  return {
    dashboard: dashboard.status === 'fulfilled' ? dashboard.value : undefined,
    trends: trends.status === 'fulfilled' ? trends.value : undefined,
    dashboardError: dashboard.status === 'rejected' ? (dashboard.reason as Error) : null,
    trendsError: trends.status === 'rejected' ? (trends.reason as Error) : null,
  };
}
