// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { setLocale } from '../../i18n/locale';
import { EnvironmentIdentity, ProjectEnvironments } from './ProjectEnvironments';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); setLocale('zh-CN'); });

function mount(fetcher: typeof fetch, project = 'demo') {
  vi.stubGlobal('fetch', fetcher);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(<QueryClientProvider client={client}>
    <MemoryRouter><ProjectEnvironments project={project} /></MemoryRouter>
  </QueryClientProvider>);
  fireEvent.click(view.container.querySelector('summary')!);
}

const list = { parentProject: 'demo', environment: null, environments: [] };

it('opens only on demand, catches reserved names and submits just the label', async () => {
  let created = false;
  const child = { project: 'demo-qa', label: 'qa' };
  const fetcher = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    expect(url).toBe('/api/v1/releases/projects/demo/environments');
    if (init?.method === 'POST') {
      expect(init.body).toBe(JSON.stringify({ label: 'qa' }));
      created = true;
      return Response.json({ code: 0, data: child }, { status: 201 });
    }
    return Response.json({ code: 0, data: { ...list, environments: created ? [child] : [] } });
  });
  mount(fetcher);
  expect(fetcher).not.toHaveBeenCalled();
  const input = await screen.findByLabelText('环境标识');
  const submit = screen.getByRole('button', { name: '创建环境' });
  for (const name of ['prod', 'pre-v2', 'pv-' + 'f'.repeat(24), 'test--a']) {
    fireEvent.change(input, { target: { value: name } });
    expect(submit).toHaveProperty('disabled', true);
  }
  fireEvent.change(input, { target: { value: 'qa' } });
  expect(screen.getByText(/新项目名为 demo-qa/)).toBeTruthy();
  fireEvent.click(submit);
  expect((await screen.findByRole('link', { name: 'demo-qa' })).getAttribute('href')).toBe('/projects/demo-qa');
  expect(screen.getByText('hachime deploy --project demo-qa')).toBeTruthy();
  await waitFor(() => expect(input).toHaveProperty('value', ''));
  expect(fetcher).toHaveBeenCalledTimes(3);
});

it('shows the production link instead of offering nested creation', async () => {
  setLocale('en');
  mount(async () => Response.json({ code: 0, data: { ...list, environment: { label: 'qa', project: 'demo-qa' } } }), 'demo-qa');
  expect((await screen.findByRole('link', { name: 'demo' })).getAttribute('href')).toBe('/projects/demo/settings/runtime');
  expect(screen.getByText(/This is a private environment/)).toBeTruthy();
  expect(screen.queryByRole('textbox')).toBeNull();
});

it('requires a fresh read after an uncertain write and preserves the draft', async () => {
  setLocale('en');
  let writes = 0;
  mount(async (_url, init) => {
    if (init?.method === 'POST') { writes++; throw new Error('no connection'); }
    return Response.json({ code: 0, data: list });
  });
  const input = await screen.findByLabelText('Environment label');
  fireEvent.change(input, { target: { value: 'qa' } });
  const submit = screen.getByRole('button', { name: 'Create environment' });
  fireEvent.click(submit);
  expect((await screen.findByRole('alert')).textContent).toContain('Refresh the list');
  expect(submit).toHaveProperty('disabled', true);
  fireEvent.click(screen.getByRole('button', { name: 'Refresh environments' }));
  await waitFor(() => expect(submit).toHaveProperty('disabled', false));
  expect(input).toHaveProperty('value', 'qa');
  expect(writes).toBe(1);
});

it('uses the declared parent, never a suffix guess, and shares the lookup between views', async () => {
  const fetcher = vi.fn(async () => Response.json({ code: 0, data: {
    parentProject: 'demo', environment: { project: 'demo-stg-pre', label: 'stg-pre' }, environments: [],
  } }));
  vi.stubGlobal('fetch', fetcher);
  const client = new QueryClient();
  const shell = (read: boolean) => <QueryClientProvider client={client}>
    <MemoryRouter>
      <EnvironmentIdentity project="demo-stg-pre" canRead={read} />
      <EnvironmentIdentity project="demo-stg-pre" canRead={read} />
    </MemoryRouter>
  </QueryClientProvider>;
  const view = render(shell(false));
  expect(fetcher).not.toHaveBeenCalled();
  expect(screen.queryByRole('link')).toBeNull();
  view.rerender(shell(true));
  const links = await screen.findAllByRole('link', { name: '返回生产项目 demo' });
  expect(links).toHaveLength(2);
  expect(links[0].getAttribute('href')).toBe('/projects/demo');
  expect(screen.getAllByText('stg-pre')).toHaveLength(2);
  expect(fetcher).toHaveBeenCalledOnce();
});

it('never points at a mismatched parent or leaks unrecognized fields', async () => {
  setLocale('en');
  vi.stubGlobal('fetch', async () => Response.json({ code: 0, data: {
    parentProject: 'other', environment: { project: 'other-stg', label: 'stg', environmentKey: 'secret-marker' },
  } }));
  render(<QueryClientProvider client={new QueryClient()}>
    <MemoryRouter><EnvironmentIdentity project="demo-stg" canRead /></MemoryRouter>
  </QueryClientProvider>);
  expect(await screen.findByRole('button', { name: 'Check parent project again' })).toBeTruthy();
  expect(screen.queryByRole('link')).toBeNull();
  expect(document.body.textContent).not.toMatch(/secret-marker|other-stg/);
  expect(screen.getByText('demo-stg')).toBeTruthy();
});
