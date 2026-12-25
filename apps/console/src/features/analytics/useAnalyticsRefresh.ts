import { hashKey, useIsFetching, useQueryClient } from '@tanstack/react-query';
import type { AnalyticsDashboardFilters } from '../../types';

/** Refresh visible reports and details for this scope, including the selected event. */
export function useAnalyticsRefresh(filters: AnalyticsDashboardFilters, refetchSnapshot: () => Promise<unknown>) {
  const client = useQueryClient();
  const behaviorKey = ['analytics-behavior', filters];
  const funnelQueries = { queryKey: ['analytics-funnel'], predicate: (query: { queryKey: readonly unknown[] }) => hashKey([query.queryKey[1]]) === hashKey([filters]) };
  const browsersQueries = { queryKey: ['analytics-browsers'], predicate: (query: { queryKey: readonly unknown[] }) => hashKey([query.queryKey[1]]) === hashKey([filters]) };
  const visitorQueries = { queryKey: ['analytics-visitor'], predicate: (query: { queryKey: readonly unknown[] }) => { const scope = query.queryKey[1] as { from?: string; to?: string } | undefined; return scope?.from === filters.from && scope?.to === filters.to; } };
  const telemetry = {
    predicate: (query: { queryKey: readonly unknown[] }) => (
      (query.queryKey[0] === 'analytics-quality' || query.queryKey[0] === 'analytics-acquisition' || query.queryKey[0] === 'analytics-attribution') &&
      hashKey([query.queryKey[1]]) === hashKey([filters])
    ),
  };
  const telemetryFetching = useIsFetching(telemetry);
  const browsersFetching = useIsFetching(browsersQueries);
  const visitorsFetching = useIsFetching(visitorQueries);
  const behaviorFetching = useIsFetching({ queryKey: behaviorKey, exact: true });
  const funnelFetching = useIsFetching(funnelQueries);
  return {
    isFetching: telemetryFetching + behaviorFetching + funnelFetching + browsersFetching + visitorsFetching > 0,
    refresh: () => Promise.all([
      refetchSnapshot(),
      client.invalidateQueries(telemetry),
      client.invalidateQueries({ queryKey: behaviorKey, exact: true }),
      client.invalidateQueries(funnelQueries),
      client.invalidateQueries(browsersQueries),
      client.invalidateQueries(visitorQueries),
    ]),
  };
}
