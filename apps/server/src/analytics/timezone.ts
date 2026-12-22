/** Reporting uses Beijing time; stored bucket/visitor keys remain UTC. */
export const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
export function beijingToday(now = new Date()): string {
  return new Date(now.getTime() + BEIJING_OFFSET_MS).toISOString().slice(0, 10);
}
/** The first retained UTC day begins at 08:00 Beijing, so it is not complete. */
export function completeRetentionFrom(now = new Date()): string {
  return new Date(Date.parse(now.toISOString().slice(0, 10)) - 88 * 86400000).toISOString().slice(0, 10);
}
// Fixed arithmetic needs no MySQL timezone tables. Preserve utcDay for visitor joins.
export const BEIJING_BUCKET_COLUMNS = `
  DATE_ADD(day, INTERVAL IF(hour >= 16, 1, 0) DAY) AS day,
  MOD(hour + 8, 24) AS hour, day AS utcDay,
  project, bucketHash, path, referrer, country, region, city, operator,
  device, browser, os, language, isOverflow, pageViews, identifiedPageViews`;
