#!/usr/bin/env node
import { beijingToday } from '../analytics/timezone';

type JsonObject = Record<string, unknown>;
type ReadinessFetch = (url: string, init: RequestInit) => Promise<Response>;
type Options = {
  environment?: NodeJS.ProcessEnv;
  fetchImpl?: ReadinessFetch;
  now?: Date;
};

class ReadinessError extends Error {}
function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new ReadinessError(message);
}
function object(value: unknown, label: string): JsonObject {
  assert(value !== null && typeof value === 'object' && !Array.isArray(value), `${label}: invalid object`);
  return value as JsonObject;
}
function count(value: unknown, label: string): number {
  assert(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0, `${label}: invalid count`);
  return value;
}
function visitors(value: unknown, pv: number, label: string): void {
  assert(value === null || (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= pv), `${label}: invalid UV`);
  assert(pv !== 0 || value === 0, `${label}: zero PV must have zero UV`);
}
function coverage(value: unknown, label: string): JsonObject {
  const result = object(value, label);
  for (const key of ['overflowPageViews', 'scopeOverflowPageViews', 'identifiedPageViews', 'previousIdentifiedPageViews']) count(result[key], `${label}.${key}`);
  for (const key of ['uvComplete', 'previousUvComplete']) assert(typeof result[key] === 'boolean', `${label}.${key}: missing completeness`);
  return result;
}
function metrics(value: unknown, covered: JsonObject, comparisonComplete: boolean, label: string): { pageViews: number; previousPageViews: number } {
  const result = object(value, label);
  const pageViews = count(result.pageViews, `${label}.pageViews`);
  const previousPageViews = count(result.previousPageViews, `${label}.previousPageViews`);
  for (const [pv, uv, identified, complete, retained] of [
    [pageViews, result.uniqueVisitors, covered.identifiedPageViews, covered.uvComplete, true],
    [previousPageViews, result.previousUniqueVisitors, covered.previousIdentifiedPageViews, covered.previousUvComplete, comparisonComplete],
  ] as const) {
    visitors(uv, pv, label);
    assert(typeof identified === 'number' && identified <= pv, `${label}: identified PV exceeds total`);
    assert(complete === (retained && identified === pv), `${label}: inconsistent UV coverage`);
    assert((uv === null) === (pv > 0 && identified === 0), `${label}: unidentified history must use null UV`);
    assert(uv === null || (typeof uv === 'number' && uv <= identified), `${label}: UV exceeds identified PV`);
  }
  return { pageViews, previousPageViews };
}
function daily(value: unknown, dates: string[], totals: { pageViews: number; previousPageViews: number }, label: string): void {
  assert(Array.isArray(value) && value.length === dates.length, `${label}: incomplete daily series`);
  let pageViews = 0;
  let previousPageViews = 0;
  value.forEach((item, index) => {
    const row = object(item, label);
    assert(row.date === dates[index], `${label}: unexpected daily date`);
    const current = count(row.pageViews, label);
    const previous = count(row.previousPageViews, label);
    visitors(row.uniqueVisitors, current, label);
    visitors(row.previousUniqueVisitors, previous, label);
    pageViews += current;
    previousPageViews += previous;
  });
  // Compare only within one response snapshot; period UV must never be summed by day.
  assert(pageViews === totals.pageViews && previousPageViews === totals.previousPageViews, `${label}: inconsistent daily PV totals`);
}
function scope(value: unknown, from: string, to: string, label: string): JsonObject {
  const result = object(value, label);
  assert(result.enabled === true && result.timezone === 'Asia/Shanghai', `${label}: analytics not enabled in Beijing time`);
  const range = object(result.range, label);
  assert(range.from === from && range.to === to, `${label}: unexpected date range`);
  assert(Object.keys(object(result.filters, label)).length === 0, `${label}: unexpected filtering`);
  assert(Array.isArray(result.excludedProjects) && result.excludedProjects.includes('mofu'), `${label}: Hachime exclusion missing`);
  return result;
}

/** Read-only activation probe. No database access, collector calls, or credential persistence. */
export async function checkAnalyticsReadiness({ environment = process.env, fetchImpl = fetch, now = new Date() }: Options = {}) {
  const rawPort = environment.PORT?.trim() || '2003';
  assert(/^\d+$/.test(rawPort) && Number(rawPort) > 0 && Number(rawPort) <= 65535, 'Invalid readiness port');
  assert(environment.MOFU_ADMIN_TOKEN?.trim(), 'Missing readiness admin authorization');
  const today = Date.parse(beijingToday(now));
  const dates = Array.from({ length: 7 }, (_, index) => new Date(today - (6 - index) * 86400000).toISOString().slice(0, 10));
  const from = dates[0];
  const to = dates[6];
  async function get(endpoint: string): Promise<unknown> {
    let response: Response;
    try {
      response = await fetchImpl(`http://127.0.0.1:${Number(rawPort)}/api/v1/analytics/${endpoint}?from=${from}&to=${to}`, {
        method: 'GET', redirect: 'error', signal: AbortSignal.timeout(15000),
        headers: { Authorization: `Bearer ${environment.MOFU_ADMIN_TOKEN}`, Accept: 'application/json' },
      });
    } catch { throw new ReadinessError(`${endpoint}: request failed`); }
    assert(response.ok, `${endpoint}: HTTP ${response.status}`);
    let body: unknown;
    try { body = await response.json(); }
    catch { throw new ReadinessError(`${endpoint}: invalid JSON`); }
    const payload = object(body, endpoint);
    assert(payload.code === 0, `${endpoint}: API request failed`);
    return payload.data;
  }

  const dashboard = scope(await get('dashboard'), from, to, 'dashboard');
  const dashboardCoverage = coverage(dashboard.coverage, 'dashboard.coverage');
  assert(typeof dashboardCoverage.comparisonComplete === 'boolean', 'dashboard: missing comparison completeness');
  const dashboardTotals = metrics(dashboard.metrics, dashboardCoverage, dashboardCoverage.comparisonComplete, 'dashboard.metrics');
  daily(dashboard.daily, dates, dashboardTotals, 'dashboard.daily');
  const activeProjects = count(object(dashboard.metrics, 'dashboard.metrics').activeProjects, 'dashboard.activeProjects');
  const rankedProjects = object(dashboard.breakdowns, 'dashboard.breakdowns').projects;
  assert(Array.isArray(rankedProjects), 'dashboard: missing project ranking');

  const trends = scope(await get('project-trends'), from, to, 'project-trends');
  const trendCoverage = coverage(trends.coverage, 'project-trends.coverage');
  assert(typeof trends.comparisonComplete === 'boolean', 'project-trends: missing comparison completeness');
  assert(Array.isArray(trends.projects), 'project-trends: missing project directory');
  const projectNames = new Set<string>();
  let projectPageViews = 0;
  let identifiedPageViews = 0;
  let previousIdentifiedPageViews = 0;
  for (const value of trends.projects) {
    const project = object(value, 'project-trends.project');
    assert(typeof project.project === 'string' && project.project.length > 0 && project.project.toLowerCase() !== 'mofu' && !projectNames.has(project.project), 'project-trends: invalid, duplicate, or excluded project');
    projectNames.add(project.project);
    const covered = coverage(project.coverage, 'project.coverage');
    const totals = metrics(project, covered, trends.comparisonComplete, 'project.metrics');
    daily(project.daily, dates, totals, 'project.daily');
    projectPageViews += totals.pageViews;
    identifiedPageViews += covered.identifiedPageViews as number;
    previousIdentifiedPageViews += covered.previousIdentifiedPageViews as number;
  }
  assert(trendCoverage.identifiedPageViews === identifiedPageViews && trendCoverage.previousIdentifiedPageViews === previousIdentifiedPageViews, 'project-trends: inconsistent identified PV total');
  assert(activeProjects <= projectNames.size && rankedProjects.length <= activeProjects, 'analytics: inconsistent project counts');
  for (const row of rankedProjects) {
    const project = object(row, 'dashboard.project');
    assert(typeof project.value === 'string' && project.value.toLowerCase() !== 'mofu' && projectNames.has(project.value), 'analytics: ranked project absent from directory or excluded');
  }
  // The two GETs may see new visits between snapshots. Their PV/UV totals need not match.
  return { projects: projectNames.size, activeProjects, dashboardPageViews: dashboardTotals.pageViews, projectPageViews };
}

if (require.main === module) {
  checkAnalyticsReadiness().then((summary) => {
    console.log(`Analytics readiness passed: ${summary.projects} projects, ${summary.activeProjects} active; dashboard ${summary.dashboardPageViews} PV, project trends ${summary.projectPageViews} PV.`);
  }).catch((error: unknown) => {
    // Never print response bodies, headers, native request errors, or environment values.
    console.error(`Analytics readiness failed: ${error instanceof ReadinessError ? error.message : 'unexpected probe failure'}`);
    process.exitCode = 1;
  });
}
