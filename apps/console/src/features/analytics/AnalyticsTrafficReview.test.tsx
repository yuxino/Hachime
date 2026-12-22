// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { AnalyticsTrafficReview } from './AnalyticsTrafficReview';
import type { RecentBehaviorVisit } from './behavior-types';

afterEach(cleanup);
it('opens the exact identity and makes the sample and classification limits visible', () => {
  const visits: RecentBehaviorVisit[] = Array.from({ length: 5 }, (_, i) => ({
    visitId: String(i), visitorId: `full-identity-${i}`, firstEventAt: '2026-09-20T09:00:00Z', lastEventAt: '2026-09-20T09:01:00Z',
    totalSteps: 2, startsMidVisit: false,
    steps: [0, 1].map(() => ({ type: 'path', value: '/', occurredAt: '2026-09-20T09:00:00Z' })),
  }));
  const onVisitor = vi.fn();
  const { rerender } = render(<AnalyticsTrafficReview visits={visits} onVisitor={onVisitor} />);
  expect(screen.getByText(/仅检查本次返回的最近访问/)).toBeTruthy();
  fireEvent.click(screen.getByText(/首页：10 分钟内 5 次访问/));
  const button = screen.getByRole('button', { name: '核查浏览器 full-identity-0' });
  fireEvent.click(button);
  expect(onVisitor).toHaveBeenCalledWith('full-identity-0', button);
  expect(screen.getByText(/不能据此认定机器人/)).toBeTruthy();
  rerender(<AnalyticsTrafficReview visits={[]} onVisitor={onVisitor} />);
  expect(screen.queryByLabelText('短时重复访问')).toBeNull();
});
