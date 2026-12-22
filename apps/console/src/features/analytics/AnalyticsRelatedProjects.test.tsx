// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { AnalyticsRelatedProjects } from './AnalyticsRelatedProjects';

afterEach(cleanup);
it('searches beyond the first five projects and keeps clear and collapse available for zero matches', () => {
  const rows = Array.from({ length: 7 }, (_, index) => ({ project: `project-${index}`, displayName: `项目 ${index}`, pageViews: 7 - index, previousPageViews: 0, changePercent: null, daily: [] }));
  const onSelect = vi.fn();
  render(<AnalyticsRelatedProjects rows={rows} metric="pv" disabled={false} onSelect={onSelect} />);
  expect(screen.getAllByRole('button', { name: /查看项目/ })).toHaveLength(5);
  expect(screen.queryByRole('textbox')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '查看全部 7 个项目' }));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '项目 6' } });
  fireEvent.click(screen.getByRole('button', { name: '查看项目：项目 6' }));
  expect(onSelect).toHaveBeenCalledWith('project-6');
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '不存在' } });
  expect(screen.getByRole('status').textContent).toBe('没有匹配的项目。');
  fireEvent.click(screen.getByRole('button', { name: '清除项目搜索' }));
  expect(screen.getAllByRole('button', { name: /查看项目/ })).toHaveLength(7);
  expect(document.activeElement).toBe(screen.getByRole('textbox'));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '不存在' } });
  fireEvent.click(screen.getByRole('button', { name: '收起项目' }));
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(screen.getAllByRole('button', { name: /查看项目/ })).toHaveLength(5);
  expect(document.activeElement).toBe(screen.getByRole('button', { name: '查看全部 7 个项目' }));
});
