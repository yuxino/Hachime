// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { PublishDialog } from './PublishDialog';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const previewId = 'ab'.repeat(12);
const base = { id: 17, project: 'demo', version: 3, previewId };
const active = { ...base, status: 'active', isCurrent: true };
const ok = (data: unknown) => Response.json({ code: 0, data });

function transport(legacy = false) {
  const events: string[] = [];
  const pending: Array<(r: Response) => void> = [];
  const paths = ['index.html', 'main.js', 'meta.json'];
  vi.stubGlobal('fetch', async (url: string) => {
    const step = url.split('/').pop()!;
    events.push(step);
    if (step === 'reserve') return ok({ ...base, previewId: legacy ? undefined : previewId, status: 'pending' });
    if (step === 'upload-urls') return ok({ buildId: base.id, urls: paths.map(path => ({ path, url: '/fixture/' + path, headers: {} })) });
    if (paths.includes(step)) return new Response(null, { status: 200 });
    if (step === 'finalize') return new Promise<Response>(resolve => pending.push(resolve));
    throw Error('Unexpected operation');
  });
  return {
    events,
    async reply(data: unknown) {
      await waitFor(() => expect(pending).toHaveLength(1));
      await act(async () => { pending.shift()!(ok(data)); });
    },
  };
}

function open() {
  const view = render(<PublishDialog projects={[]} local onRefresh={() => {}} onOpen={() => {}} onClose={() => {}} />);
  fireEvent.change(screen.getByLabelText('项目标识'), { target: { value: 'demo' } });
  const files = ['index.html', 'main.js'].map(path =>
    Object.defineProperty(new File(['fixture'], path), 'webkitRelativePath', { value: 'dist/' + path }));
  fireEvent.change(screen.getByLabelText('选择站点目录'), { target: { files } });
  fireEvent.change(screen.getByLabelText('发布密钥'), { target: { value: 'fixture-only' } });
  return view;
}
async function start() {
  const view = open();
  const submit = view.container.querySelector('button[type=submit]')!;
  await waitFor(() => expect(submit).toHaveProperty('disabled', false));
  fireEvent.click(submit);
  return view;
}
function retry() {
  expect(screen.queryByText('发布结果')).toBeNull();
  expect(screen.getByText(/2 个文件/)).toBeTruthy();
  const button = screen.getByRole('button', { name: '重新确认版本' });
  expect(button).toHaveProperty('disabled', false);
  fireEvent.click(button);
  expect(button).toHaveProperty('disabled', true);
}

it.each([
  ['missing boolean', { isCurrent: undefined }],
  ['foreign project', { project: 'other' }],
  ['missing project', { project: undefined }],
  ['wrong version', { version: 4 }],
  ['wrong build', { id: 19 }],
  ['wrong preview', { previewId: 'cd'.repeat(12) }],
  ['missing preview', { previewId: undefined }],
  ['missing version', { version: undefined }],
  ['missing id', { id: undefined }],
  ['missing status', { status: undefined }],
  ['inconsistent uploaded', { status: 'uploaded' }],
] as const)('retains the original upload on %s through multiple retries', async (_, change) => {
  const service = transport();
  await start();
  await service.reply({ ...active, ...change });
  retry();
  await service.reply({ ...active, project: 'other' });
  retry();
  await service.reply({ ...active, previewId: 'ef'.repeat(12) });
  retry();
  await service.reply(active);
  expect(screen.getByText('已切换到新版本')).toBeTruthy();
  expect(service.events).toEqual(['reserve', 'upload-urls', 'index.html', 'main.js', 'meta.json',
    'finalize', 'finalize', 'finalize', 'finalize']);
});

it.each([null, '2026-03-01T00:00:00Z'])('accepts legacy uploaded/false with activation %s', async activatedAt => {
  const service = transport(true);
  await start();
  await service.reply({ ...base, previewId: undefined, status: 'uploaded', isCurrent: false, activatedAt });
  expect(screen.getByText('发布结果')).toBeTruthy();
  expect(screen.queryByText('已切换到新版本')).toBeNull();
  expect(screen.getByText(activatedAt ? /核对当前状态/ : /候选版本尚未上线/)).toBeTruthy();
});

it('does not settle a newly opened dialog with an old delayed response', async () => {
  const service = transport();
  const old = await start();
  await waitFor(() => expect(service.events.at(-1)).toBe('finalize'));
  old.unmount();
  open();
  fireEvent.change(screen.getByLabelText('项目标识'), { target: { value: 'other' } });
  await service.reply(active);
  expect(screen.queryByText('发布结果')).toBeNull();
  expect(screen.getByLabelText('项目标识')).toHaveProperty('value', 'other');
  expect(screen.getByText(/2 个文件/)).toBeTruthy();
});
