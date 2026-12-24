// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.doUnmock('./WorkspaceRouter');
  vi.resetModules();
});

it('shows loading feedback before opening the workspace with the verified access mode', async () => {
  let resolveModule!: (value: typeof import('./WorkspaceRouter')) => void;
  vi.doMock('./WorkspaceRouter', () => new Promise<typeof import('./WorkspaceRouter')>((resolve) => { resolveModule = resolve; }));
  const { default: WorkspaceEntry } = await import('./WorkspaceEntry');
  render(<WorkspaceEntry authRequired={false} />);
  expect(screen.getByRole('status').textContent).toContain('正在打开工作区');
  expect(screen.getByRole('status').className).toBe('hachime-boot');
  expect(screen.getByText('Hachime')).toBeTruthy();
  await waitFor(() => expect(resolveModule).toBeTypeOf('function'));
  await act(async () => {
    resolveModule({ WorkspaceRouter: ({ authRequired }: { authRequired: boolean }) => (
      <div>{authRequired ? 'locked workspace' : 'verified workspace'}</div>
    ) });
  });
  expect(screen.getByText('verified workspace')).toBeTruthy();
});

it('offers recovery without losing the current deep link when a workspace chunk fails', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.doMock('./WorkspaceRouter', () => Promise.reject(new Error('chunk unavailable')));
  window.history.replaceState(null, '', '/projects/orbit-web/versions/97?view=files');
  const { default: WorkspaceEntry } = await import('./WorkspaceEntry');
  render(<WorkspaceEntry authRequired />);
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(screen.getByRole('button', { name: '重新加载' })).toBeTruthy();
  expect(window.location.pathname + window.location.search).toBe('/projects/orbit-web/versions/97?view=files');
});
