// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectOverview } from '../../types';
import { AnalyticsProjectTrends } from './AnalyticsProjectTrends';
import { projectTrendsFixture } from './project-trends-fixture.test-data';

afterEach(() => cleanup());
function fixture() {
  const data = projectTrendsFixture();
  data.projects.forEach((project, index) => {
    project.uniqueVisitors = index === 0 ? 3 : index === 1 ? 8 : 0;
    project.previousUniqueVisitors = index === 0 ? 2 : index === 1 ? 4 : 0;
    project.coverage = {
      overflowPageViews: 0,
      scopeOverflowPageViews: 0,
      identifiedPageViews: project.pageViews,
      uvComplete: true,
      previousUvComplete: true,
    };
  });
  return data;
}
function show(overrides: Partial<React.ComponentProps<typeof AnalyticsProjectTrends>> = {}, search = '') {
  const data = fixture();
  return render(
    <MemoryRouter initialEntries={['/analytics' + search]}>
      <AnalyticsProjectTrends
        data={data}
        overviews={[]}
        filters={{ ...data.range, ...data.filters }}
        isLoading={false}
        isFetching={false}
        error={null}
        onRetry={vi.fn()}
        onExplore={vi.fn()}
        {...overrides}
      />
    </MemoryRouter>,
  );
}
function overview(overrides: Partial<ProjectOverview> = {}): ProjectOverview {
  return {
    project: 'lumen',
    displayName: 'Lumen',
    description: null,
    routingMode: 'history',
    indexFile: 'index.html',
    accessPolicy: 'public',
    liveDomain: 'lumen.example.com',
    liveUrl: 'https://lumen.example.com/',
    iconUrl: null,
    currentVersion: 4,
    currentVersionDomain: 'lumen-v4.example.com',
    currentVersionUrl: 'https://lumen-v4.example.com/',
    currentStatus: 'active',
    latestAvailableVersion: 8,
    latestAvailableUrl: 'https://lumen-v8.example.com/',
    lastBuildVersion: 9,
    lastBuildStatus: 'failed',
    lastBuildAt: null,
    ...overrides,
  };
}
const names = () =>
  within(screen.getByRole('list', { name: '项目表现概览' }))
    .getAllByRole('listitem')
    .map((card) => card.querySelector('.analytics-project-name')?.textContent);
const row = (name: string) => screen.getByRole('button', { name: `查看 ${name} 的访问统计` }).closest('li')!;
function sortBy(label: string) {
  fireEvent.click(screen.getByRole('combobox', { name: '项目趋势排序' }));
  fireEvent.click(screen.getByRole('option', { name: label }));
}

describe('project comparison workspace', () => {
  it('shows each project bot UV and PV without hiding missing identities', () => {
    const data = fixture();
    const zero = { pageViews: 0, uniqueVisitors: 0, identifiedPageViews: 0, uvComplete: true };
    data.projects[0].traffic = { nonBots: zero, unclassified: zero, bots: { pageViews: 12, uniqueVisitors: 4, identifiedPageViews: 8, uvComplete: false } };
    data.projects[1].traffic = { nonBots: zero, unclassified: zero, bots: { pageViews: 5, uniqueVisitors: null, identifiedPageViews: 0, uvComplete: false } };
    show({ data });
    expect(row('Lumen').querySelector('.analytics-project-bots')?.textContent).toContain('≥4 UV·12 PV');
    expect(row('Atlas').querySelector('.analytics-project-bots')?.textContent).toContain('未记录 UV·5 PV');
  });
  it('keeps exact summary counts when filtering the compact project list', () => {
    show();
    expect(row('Atlas').querySelector('.analytics-project-uv')?.textContent).toBe('UV8');
    expect(row('Lumen').querySelector('.analytics-project-uv')?.textContent).toBe('UV3');
    fireEvent.change(screen.getByLabelText('搜索全部项目趋势'), { target: { value: 'Lumen' } });
    expect(names()).toEqual(['Lumen']);
    expect(row('Lumen').querySelector('.analytics-project-uv')?.textContent).toBe('UV3');
    expect(row('Lumen').querySelector('.analytics-project-pv')?.textContent).toBe('PV60');
  });
  it('opens the shared project detail without changing the list', () => {
    const onExplore = vi.fn();
    show({ onExplore });
    fireEvent.click(screen.getByRole('button', { name: '查看 Lumen 的访问统计' }));
    expect(onExplore).toHaveBeenCalledWith('lumen');
    expect(names()).toHaveLength(2);
  });
  it('defaults to UV ranking, exposes PV separately and sorts in both directions', () => {
    show();
    expect(names()[0]).toBe('Atlas');
    expect(row('Atlas').querySelector('.analytics-project-uv')?.textContent).toContain('8');
    expect(row('Atlas').querySelector('.analytics-project-pv')?.textContent).toContain('40');
    sortBy('PV 从高到低');
    expect(names()[0]).toBe('Lumen');
    sortBy('PV 从低到高');
    expect(names()[0]).toBe('Atlas');
    expect(screen.getByRole('combobox', { name: '项目趋势排序' }).textContent).toContain('PV 从低到高');
  });
  it('hides zero traffic in both periods but keeps traffic in the comparison period', () => {
    const data = fixture();
    data.projects[2].previousPageViews = 12;
    show({ data });
    expect(names()).toContain('空项目');
    cleanup();
    show({ data }, '?compare=0');
    expect(names()).not.toContain('空项目');
    cleanup();
    data.projects[2].previousPageViews = 0;
    show({ data }, '?compareProjects=sandbox,lumen');
    expect(names()).toContain('空项目');
    fireEvent.click(screen.getByRole('button', { name: '清空对比' }));
    expect(names()).not.toContain('空项目');
  });
  it('includes more than 50 active projects and searches locally', () => {
    const data = fixture();
    data.projects = Array.from({ length: 62 }, (_, index) => ({
      ...data.projects[0], project: `project-${index + 1}`, displayName: `项目 ${index + 1}`,
      pageViews: index === 61 ? 0 : 100, previousPageViews: 0,
    }));
    show({ data });
    expect(names()).toHaveLength(61);
    expect(screen.queryByRole('button', { name: /查看全部.*个项目/ })).toBeNull();
    fireEvent.change(screen.getByLabelText('搜索全部项目趋势'), { target: { value: 'project-61' } });
    expect(names()).toEqual(['项目 61']);
  });
  it('exposes both sort directions in the shared desktop and mobile control', () => {
    show();
    const sort = screen.getByRole('combobox', { name: '项目趋势排序' });
    fireEvent.click(sort);
    fireEvent.click(screen.getByRole('option', { name: 'UV 从低到高' }));
    expect(names()).toEqual(['Lumen', 'Atlas']);
    expect(sort.textContent).toContain('UV 从低到高');
    fireEvent.click(sort);
    fireEvent.click(screen.getByRole('option', { name: 'PV 从高到低' }));
    expect(names()).toEqual(['Lumen', 'Atlas']);
    fireEvent.click(sort);
    fireEvent.click(screen.getByRole('option', { name: '名称正序' }));
    const ascending = names();
    fireEvent.click(sort);
    fireEvent.click(screen.getByRole('option', { name: '名称倒序' }));
    expect(names()).toEqual(ascending.reverse());
  });
  it('returns from comparison to the same search and preserves selected projects', () => {
    show({}, '?projectQuery=Lumen&compareProjects=lumen,atlas');
    const list = screen.getByRole('region', { name: '全部项目趋势' });
    const scroll = vi.fn();
    list.scrollIntoView = scroll;
    fireEvent.click(screen.getByRole('button', { name: '返回选择项目' }));
    expect(scroll).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(list);
    expect((screen.getByRole('textbox', { name: '搜索全部项目趋势' }) as HTMLInputElement).value).toBe('Lumen');
    expect(screen.getByRole('slider', { name: '项目对比日期' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '清空对比' }));
    expect(scroll).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('region', { name: '项目对比' })).toBeNull();
    expect(names()).toEqual(['Lumen']);
  });
  it('sorts metric growth, refuses incomplete UV comparisons and avoids infinite percentages', () => {
    const data = fixture();
    data.projects[0].previousUniqueVisitors = 0;
    show({ data }, '?projectSort=growth');
    expect(names()[0]).toBe('Atlas');
    expect(within(row('Lumen')).getByText('新增')).toBeTruthy();
    expect(row('Lumen').querySelector('.analytics-project-change .lucide-arrow-up')).toBeTruthy();
    expect(screen.queryByText(/Infinity|NaN|∞/)).toBeNull();
    cleanup();
    data.comparisonComplete = false;
    show({ data }, '?projectSort=growth');
    expect(screen.getAllByLabelText(/较前期：前期超出保留范围/)).toHaveLength(2);
    expect(screen.queryByText('前期超出保留范围')).toBeNull();
    expect(row('Lumen').querySelector('.analytics-project-change svg')).toBeNull();
    expect(screen.queryByText(/100.0%/)).toBeNull();
  });
  it('distinguishes decreases, unchanged values and unavailable comparisons with compact indicators', () => {
    const data = fixture();
    data.projects[0].uniqueVisitors = 1;
    data.projects[1].uniqueVisitors = 4;
    show({ data });
    expect(within(row('Lumen')).getByText('50.0%')).toBeTruthy();
    expect(row('Lumen').querySelector('.analytics-project-change .lucide-arrow-down')).toBeTruthy();
    expect(within(row('Lumen')).getByLabelText('Lumen UV 较前期：减少 1')).toBeTruthy();
    expect(within(row('Atlas')).getByText('持平')).toBeTruthy();
    expect(row('Atlas').querySelector('.analytics-project-change .lucide-minus')).toBeTruthy();
    cleanup();
    data.projects[0].coverage!.uvComplete = false;
    show({ data });
    expect(within(row('Lumen')).getByLabelText('Lumen UV 较前期：UV 覆盖不完整，暂不比较')).toBeTruthy();
    expect(row('Lumen').querySelector('.analytics-project-change svg')).toBeNull();
    expect(screen.queryByText('UV 覆盖不完整，暂不比较')).toBeNull();
  });
  it('compares at most four projects on one date scale and allows removing or clearing selections', () => {
    const data = fixture();
    const onExplore = vi.fn();
    data.projects.push(
      ...[4, 5, 6].map((index) => ({ ...data.projects[0], project: `p${index}`, displayName: `项目 ${index}` })),
    );
    show({ data, onExplore });
    for (const name of ['Lumen', 'Atlas', '项目 5', '项目 4'])
      fireEvent.click(screen.getByRole('checkbox', { name: `对比 ${name}` }));
    expect((screen.getByRole('checkbox', { name: '对比 项目 6' }) as HTMLInputElement).disabled).toBe(true);
    expect(onExplore).not.toHaveBeenCalled();
    const chart = screen.getByRole('slider', { name: '项目对比日期' });
    const scroll = vi.fn();
    screen.getByRole('region', { name: '项目对比' }).scrollIntoView = scroll;
    fireEvent.click(screen.getByRole('button', { name: '查看对比' }));
    expect(scroll).toHaveBeenCalledOnce();
    fireEvent.keyDown(chart, { key: 'Home' });
    expect(chart.getAttribute('aria-valuetext')).toContain(data.range.from);
    fireEvent.click(screen.getByRole('button', { name: '移除 Lumen 对比' }));
    expect((screen.getByRole('checkbox', { name: '对比 项目 6' }) as HTMLInputElement).disabled).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: '清空对比' }));
    expect(screen.queryByRole('region', { name: '项目对比' })).toBeNull();
  });
  it('keeps exact dates and combined dimensions in drilldown and opens the official site independently of candidate versions', () => {
    const data = fixture();
    data.filters = { country: 'CN', path: '/docs' };
    show(
      { data, overviews: [overview()], filters: { ...data.range, ...data.filters } },
      '?country=CN&path=%2Fdocs&techView=browser&compare=0&compareProjects=lumen,atlas',
    );
    fireEvent.click(screen.getByRole('button', { name: '查看 Lumen 的访问统计' }));
    const open = screen.getByRole('link', { name: '打开官网：Lumen（新标签页）' });
    expect(open.getAttribute('href')).toBe('https://lumen.example.com/');
    expect(open.getAttribute('target')).toBe('_blank');
    expect(open.getAttribute('rel')).toBe('noopener noreferrer');
    expect(row('Atlas').querySelector('a[target="_blank"]')).toBeNull();
  });
  it('never falls back to a candidate when the official site is unpublished or unsafe, and rejects unsafe icons', () => {
    const { container } = show({
      overviews: [
        overview({
          currentVersion: null,
          currentStatus: null,
          currentVersionUrl: null,
          iconUrl: 'javascript:alert(1)',
        }),
        overview({
          project: 'atlas',
          liveUrl: 'https://user:pass@atlas.example.com/',
          iconUrl: '/project-logo.png',
        }),
      ],
    });
    expect(within(row('Lumen')).queryByRole('link', { name: /打开/ })).toBeNull();
    expect(within(row('Atlas')).queryByRole('link', { name: /打开/ })).toBeNull();
    expect(container.querySelectorAll('img')).toHaveLength(1);
    fireEvent.error(container.querySelector('img')!);
    expect(container.querySelector('img')).toBeNull();
    cleanup();
    show({ overviews: [overview({ liveUrl: 'javascript:alert(1)' })] });
    expect(screen.queryByRole('link', { name: /新标签页/ })).toBeNull();
    cleanup();
    show({ overviews: [overview({ liveUrl: null })] });
    expect(screen.queryByRole('link', { name: /新标签页/ })).toBeNull();
  });
  it('blocks stale-scope drilldown and comparison, retains values and offers retry', () => {
    const data = fixture(),
      retry = vi.fn();
    show({ data, filters: { ...data.range, country: 'CN' }, error: new Error('Network offline'), onRetry: retry });
    expect(screen.getByText(/项目列表暂为上一次筛选结果/)).toBeTruthy();
    expect(screen.getByRole('list', { name: '项目表现概览' })).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
    expect((screen.getAllByRole('checkbox')[0] as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: '查看 Lumen 的访问统计' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '重试项目趋势' }));
    expect(retry).toHaveBeenCalledOnce();
  });
  it('does not fabricate rows during loading and excludes Hachime even if present in the response', () => {
    show({ data: undefined, isLoading: true });
    expect(screen.queryByRole('list', { name: '项目表现概览' })).toBeNull();
    cleanup();
    const data = fixture();
    data.projects.unshift({
      ...data.projects[0],
      project: 'mofu',
      displayName: 'Hachime',
      pageViews: 100000,
      uniqueVisitors: 100000,
    });
    show({ data });
    expect(names()).toEqual(['Atlas', 'Lumen']);
  });
  it('preserves period UV, partial coverage, missing values and successful zero counts', () => {
    const data = fixture();
    data.projects[0].coverage!.uvComplete = false;
    data.projects[0].coverage!.identifiedPageViews = 30;
    data.projects[0].daily = data.projects[0].daily.map((day) => ({ ...day, uniqueVisitors: 2 }));
    data.projects[1].uniqueVisitors = null;
    data.projects[2].previousPageViews = 5;
    show({ data });
    expect(row('Lumen').querySelector('.analytics-project-uv')?.textContent).toContain('≥3');
    expect(row('Lumen').querySelector('.analytics-project-uv')?.getAttribute('title')).toContain('50%');
    expect(row('Lumen').textContent).not.toContain('50% 的 PV');
    expect(row('Atlas').querySelector('.analytics-project-uv')?.textContent).toContain('—');
    expect(row('空项目').querySelector('.analytics-project-uv')?.textContent).toContain('0');
    expect(names().at(-1)).toBe('Atlas');
  });
});
