// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { AnalyticsJourney } from './AnalyticsJourney';
import { AnalyticsPageNames } from './AnalyticsPageNames';
import { behaviorFixture } from './behavior-fixture.test-data';

afterEach(cleanup);

describe('content and subsequent activity', () => {
  it('selects a titled page inline, filters recent visits, and clears the page without losing the report', () => {
    const data = behaviorFixture();
    data.activity = { visits: 2, singlePageVisits: 1, multiPageVisits: 1, eventVisits: 1, pages: [
      { path: '/', visits: 2, entries: 2, lastObserved: 1, next: [{ type: 'path', value: '/download', visits: 1 }] },
      { path: '/download', visits: 1, entries: 0, lastObserved: 0, next: [{ type: 'event', value: 'outbound', target: 'https://example.com/file', visits: 1 }] },
    ] };
    render(<AnalyticsPageNames.Provider value={{ '/download': '下载页面' }}><AnalyticsJourney data={data} onFunnel={() => {}} /></AnalyticsPageNames.Provider>);
    fireEvent.click(screen.getByRole('button', { name: /下载页面.*1 次访问/ }));
    const detail = screen.getByLabelText('下载页面的后续');
    expect(within(detail).getByText('接下来做了什么')).toBeTruthy();
    expect(within(detail).getByRole('link').getAttribute('href')).toBe('https://example.com/file');
    expect(screen.getByText('所有行为 · 看过 下载页面')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '清除筛选' }));
    expect(screen.queryByLabelText('下载页面的后续')).toBeNull();
    expect(screen.getByLabelText('看了什么内容')).toBeTruthy();
  });
  it('does not claim repeated views of one page are multi-page browsing', () => {
    const data = behaviorFixture();
    data.activity = { visits: 2, singlePageVisits: 1, multiPageVisits: 1, eventVisits: 0, pages: [] };
    data.recentVisits = [
      { firstEventAt: '2026-09-13T01:00:00.000Z', lastEventAt: '2026-09-13T01:00:01.000Z', totalSteps: 2, startsMidVisit: false, steps: [{ type: 'path', value: '/', occurredAt: '2026-09-13T01:00:00.000Z' }, { type: 'path', value: '/', occurredAt: '2026-09-13T01:00:01.000Z' }] },
      { firstEventAt: '2026-09-13T00:00:00.000Z', lastEventAt: '2026-09-13T00:00:01.000Z', totalSteps: 2, startsMidVisit: false, steps: [{ type: 'path', value: '/', occurredAt: '2026-09-13T00:00:00.000Z' }, { type: 'path', value: '/article', occurredAt: '2026-09-13T00:00:01.000Z' }] },
    ];
    render(<AnalyticsJourney data={data} onFunnel={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: /继续浏览/ }));
    const visits = screen.getByRole('region', { name: '最近访问' });
    expect(within(visits).getAllByLabelText(/查看访问.*的经过/)).toHaveLength(1);
    expect(within(visits).getByText('08:00:00', { selector: 'strong' })).toBeTruthy();
  });
});
