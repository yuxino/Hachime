/** Classification is descriptive: nonBots are not proof of human visitors. */
export const TRAFFIC_CLASS_SQL = "CASE WHEN isOverflow = 1 THEN 'unclassified' WHEN device = 'bot' OR browser = 'bot' THEN 'bots' ELSE 'nonBots' END";
export const TRAFFIC_GROUPS = ['bots', 'nonBots', 'unclassified'] as const;
export type TrafficGroup = typeof TRAFFIC_GROUPS[number];
export type TrafficMetric = { pageViews: number; uniqueVisitors: number | null; identifiedPageViews: number; uvComplete: boolean };
export type Traffic = Record<TrafficGroup, TrafficMetric>;
export function emptyTraffic(): Traffic {
  return Object.fromEntries(TRAFFIC_GROUPS.map(group => [group, { pageViews: 0, uniqueVisitors: 0, identifiedPageViews: 0, uvComplete: true }])) as Traffic;
}
export function finishTraffic(traffic: Traffic): void {
  for (const metric of Object.values(traffic)) {
    metric.uniqueVisitors = metric.pageViews === 0 ? 0 : metric.identifiedPageViews === 0 ? null : metric.uniqueVisitors;
    metric.uvComplete = metric.pageViews === metric.identifiedPageViews;
  }
}
