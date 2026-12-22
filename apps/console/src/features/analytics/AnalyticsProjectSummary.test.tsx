// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { AnalyticsProjectSummary } from './AnalyticsProjectSummary';
import { projectTrendsFixture } from './project-trends-fixture.test-data';

afterEach(() => cleanup());

function show(onOpen = vi.fn()) {
  const data = projectTrendsFixture();
  data.projects.forEach((project, index) => {
    project.uniqueVisitors = index === 0 ? 3 : index === 1 ? 8 : 0;
    project.previousUniqueVisitors = index === 0 ? 2 : index === 1 ? 4 : 0;
    project.coverage = { overflowPageViews: 0, scopeOverflowPageViews: 0, identifiedPageViews: project.pageViews, uvComplete: true, previousUvComplete: true };
  });
  render(<MemoryRouter><AnalyticsProjectSummary data={data} overviews={[]} metric="pv" stale={false} onOpen={onOpen} /></MemoryRouter>);
  return { data, onOpen };
}

it('shows a compact real project table without comparison controls or fabricated values', () => {
  show();
  const table = screen.getByRole('table', { name: '各项目访问表现' });
  const rows = within(table).getAllByRole('row');
  expect(rows[1].textContent).toContain('Lumen');
  expect(rows[1].textContent).toContain('60');
  expect(rows[1].textContent).toContain('3');
  expect(rows[2].textContent).toContain('Atlas');
  expect(table.textContent).not.toContain('Infinity');
  expect(within(table).queryByRole('checkbox')).toBeNull();
});

it('opens a project directly and preserves incomplete UV notation', () => {
  const { data, onOpen } = show();
  data.projects[0].coverage!.uvComplete = false;
  cleanup();
  render(<MemoryRouter><AnalyticsProjectSummary data={data} overviews={[]} metric="pv" stale={false} onOpen={onOpen} /></MemoryRouter>);
  expect(screen.getByRole('table').textContent).toContain('≥3');
  fireEvent.click(screen.getByRole('button', { name: '查看 Lumen 的访问统计' }));
  expect(onOpen).toHaveBeenCalledWith('lumen');
});
