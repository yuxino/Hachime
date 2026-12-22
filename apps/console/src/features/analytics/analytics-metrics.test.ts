import { describe, expect, it } from 'vitest';
import { metricChange, metricValue, summarizeProjects } from './analytics-metrics';
import { projectTrendsFixture } from './project-trends-fixture.test-data';

const complete = { overflowPageViews: 0, scopeOverflowPageViews: 0, uvComplete: true, previousUvComplete: true };
describe('analytics period consistency', () => {
  it('sums projects, excludes Hachime and does not sum daily visitors to get period UV', () => {
    const data = projectTrendsFixture();
    data.projects[0] = {
      ...data.projects[0],
      uniqueVisitors: 3,
      previousUniqueVisitors: 2,
      coverage: complete,
      daily: data.projects[0].daily.map((day) => ({ ...day, uniqueVisitors: 2, previousUniqueVisitors: 1 })),
    };
    data.projects[1] = {
      ...data.projects[1],
      uniqueVisitors: 4,
      previousUniqueVisitors: 3,
      coverage: complete,
      daily: data.projects[1].daily.map((day) => ({ ...day, uniqueVisitors: 2, previousUniqueVisitors: 1 })),
    };
    data.projects.push({ ...data.projects[0], project: 'Mofu', pageViews: 999, uniqueVisitors: 999 });
    const summary = summarizeProjects(data);
    expect(summary.metrics).toEqual({
      pageViews: 100,
      previousPageViews: 80,
      uniqueVisitors: 7,
      previousUniqueVisitors: 5,
      activeProjects: 2,
    });
    expect(summary.daily[0].uniqueVisitors).toBe(4);
    expect(summary.daily.reduce((sum, day) => sum + day.uniqueVisitors!, 0)).toBe(28);
    expect(summary.coverage.uvComplete).toBe(true);
  });
  it('retains null for wholly unidentified traffic and a lower bound for partial traffic', () => {
    const data = projectTrendsFixture();
    expect(summarizeProjects(data).metrics.uniqueVisitors).toBeNull();
    data.projects[0].uniqueVisitors = 3;
    expect(summarizeProjects(data).metrics.uniqueVisitors).toBe(3);
    expect(summarizeProjects(data).coverage.uvComplete).toBe(false);
    data.projects.forEach((project) => {
      project.pageViews = 0;
    });
    expect(summarizeProjects(data).metrics.uniqueVisitors).toBe(0);
    expect(metricValue({ pageViews: 0 }, 'uv')).toBe(0);
  });
  it('only computes UV growth for comparable full coverage in both periods', () => {
    const counts = { pageViews: 100, previousPageViews: 50, uniqueVisitors: 10, previousUniqueVisitors: 5 };
    expect(metricChange(counts, complete, 'uv', true)).toMatchObject({ label: '+100.0%', delta: 5 });
    expect(metricChange(counts, { ...complete, previousUvComplete: false }, 'uv', true).delta).toBeNull();
    expect(metricChange(counts, complete, 'uv', false).delta).toBeNull();
    expect(metricChange(counts, undefined, 'pv', true).delta).toBe(50);
    expect(metricChange({ ...counts, previousUniqueVisitors: 0 }, complete, 'uv', true)).toMatchObject({
      label: '新增访问',
      percent: null,
    });
  });
});
