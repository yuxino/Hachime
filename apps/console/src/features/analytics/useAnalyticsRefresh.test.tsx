// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useAnalyticsRefresh } from './useAnalyticsRefresh';

afterEach(cleanup);
it('refreshes active behavior and funnels only in the exact scope, preserving narrower scopes', async () => {
  const scope = { from: '2026-09-07', to: '2026-09-13', project: 'lumen' };
  const other = { ...scope, country: 'CN' };
  const snapshot = vi.fn(async () => 1);
  const browsers = vi.fn(async () => 1), otherBrowsers = vi.fn(async () => 1), visitor = vi.fn(async () => 1);
  const behavior = vi.fn(async () => 1), funnel = vi.fn(async () => 1), otherBehavior = vi.fn(async () => 1), otherFunnel = vi.fn(async () => 1);
  const quality = vi.fn(async () => 1), acquisition = vi.fn(async () => 1), otherQuality = vi.fn(async () => 1);
  const attribution = vi.fn(async () => 1), otherAttribution = vi.fn(async () => 1);
  function Harness() {
    useQuery({ queryKey: ['analytics-attribution', scope, 'signup'], queryFn: attribution });
    useQuery({ queryKey: ['analytics-attribution', other, 'signup'], queryFn: otherAttribution });
    useQuery({ queryKey: ['analytics-quality', scope], queryFn: quality });
    useQuery({ queryKey: ['analytics-acquisition', scope], queryFn: acquisition });
    useQuery({ queryKey: ['analytics-quality', other], queryFn: otherQuality });
    useQuery({ queryKey: ['analytics-browsers', scope, { activity: 'download', offset: 25 }], queryFn: browsers });
    useQuery({ queryKey: ['analytics-browsers', other, { activity: 'all' }], queryFn: otherBrowsers });
    useQuery({ queryKey: ['analytics-visitor', { from: scope.from, to: scope.to, visitorId: 'example' }], queryFn: visitor });
    useQuery({ queryKey: ['analytics-behavior', scope], queryFn: behavior });
    useQuery({ queryKey: ['analytics-funnel', scope, { steps: [] }], queryFn: funnel });
    useQuery({ queryKey: ['analytics-behavior', other], queryFn: otherBehavior });
    useQuery({ queryKey: ['analytics-funnel', other, { steps: [] }], queryFn: otherFunnel });
    const { refresh, isFetching } = useAnalyticsRefresh(scope, snapshot);
    return <button disabled={isFetching} onClick={() => void refresh()}>刷新</button>;
  }
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  render(<QueryClientProvider client={client}><Harness /></QueryClientProvider>);
  await waitFor(() => expect((screen.getByRole('button') as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole('button'));
  await waitFor(() => expect(funnel).toHaveBeenCalledTimes(2));
  expect(behavior).toHaveBeenCalledTimes(2);
  expect(snapshot).toHaveBeenCalledOnce();
  expect(quality).toHaveBeenCalledTimes(2);
  expect(acquisition).toHaveBeenCalledTimes(2);
  expect(attribution).toHaveBeenCalledTimes(2);
  expect(otherAttribution).toHaveBeenCalledOnce();
  expect(otherQuality).toHaveBeenCalledOnce();
  expect(otherBehavior).toHaveBeenCalledOnce();
  expect(otherFunnel).toHaveBeenCalledOnce();
  expect(browsers).toHaveBeenCalledTimes(2);
  expect(visitor).toHaveBeenCalledTimes(2);
  expect(otherBrowsers).toHaveBeenCalledOnce();
});
