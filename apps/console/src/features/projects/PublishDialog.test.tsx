// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { PublishDialog } from './PublishDialog';

afterEach(() => { cleanup(); vi.unstubAllEnvs(); });

it('closes the native dialog while still attached so the browser can restore focus', () => {
  const { unmount } = render(<PublishDialog projects={[]} local onRefresh={vi.fn()} onOpen={vi.fn()} onClose={vi.fn()} />);
  const dialog = screen.getByRole<HTMLDialogElement>('dialog');
  // jsdom has no native dialog lifecycle. Removal before close() loses the opener.
  const close = vi.fn(() => dialog.isConnected);
  dialog.close = close;
  unmount();
  expect(close).toHaveReturnedWith(true);
});

it('installs the matching verified archive locally and never suggests deploying to a fallback project', () => {
  const { version } = JSON.parse(readFileSync('../../packages/cli/package.json', 'utf8'));
  render(<PublishDialog projects={[]} local onRefresh={vi.fn()} onOpen={vi.fn()} onClose={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: '命令行' }));
  const install = screen.getByLabelText<HTMLInputElement>('1. 安装 CLI');
  expect(install.value).toBe(`npm i --prefix ./.hachime-cli --ignore-scripts ./hachime-${version}.tgz`);
  expect(screen.getByRole('link', { name: 'GitHub Release' }).getAttribute('href')).toBe(`https://github.com/yuxino/Hachime/releases/tag/v${version}`);
  const cli = 'node ./.hachime-cli/node_modules/hachime/dist/cli.js';
  expect(screen.getByLabelText<HTMLInputElement>('2. 登录当前实例').value).toBe(`${cli} login --api ${location.origin}/api/v1`);
  expect(screen.queryByDisplayValue(/--project/)).toBeNull();
  const project = screen.getByLabelText('项目标识');
  fireEvent.change(project, { target: { value: 'invalid slug' } });
  expect(screen.queryByDisplayValue(/--project/)).toBeNull();
  fireEvent.change(project, { target: { value: 'sora-stg' } });
  expect(screen.getByDisplayValue(`${cli} deploy dist --project sora-stg`)).toBeTruthy();
  expect(screen.getByText(/首次发布默认公开/)).toBeTruthy();
  fireEvent.click(screen.getByLabelText('本次仅预览'));
  expect(screen.getByLabelText('1. 安装 CLI')).toBe(install);
  expect(screen.getByLabelText('2. 登录当前实例')).toHaveProperty('value', `${cli} login --api ${location.origin}/api/v1`);
  expect(screen.getByLabelText('3. 创建预览')).toHaveProperty('value', `${cli} deploy dist --project sora-stg --preview`);
  expect(screen.queryByDisplayValue(`${cli} deploy dist --project sora-stg`)).toBeNull();
  fireEvent.click(screen.getByLabelText('本次仅预览'));
  expect(screen.getByLabelText('3. 在站点目录中发布')).toHaveProperty('value', `${cli} deploy dist --project sora-stg`);
});

it.each([
  ['https://user:fixture@api.example.test/base/api/v1?token=private#fragment', 'login --api https://api.example.test/base/api/v1'],
  ['https://api.example.test/unsafe&path', 'login'],
])('keeps credentials and shell syntax out of the login command', (api, command) => {
  vi.stubEnv('VITE_API_BASE_URL', api);
  render(<PublishDialog projects={[]} local onRefresh={vi.fn()} onOpen={vi.fn()} onClose={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: '命令行' }));
  expect(screen.getByLabelText<HTMLInputElement>('2. 登录当前实例').value).toBe('node ./.hachime-cli/node_modules/hachime/dist/cli.js ' + command);
});

it('offers an optional, collapsed release tag and keeps folder publishing unchanged by default', () => {
  render(<PublishDialog projects={[]} local onRefresh={vi.fn()} onOpen={vi.fn()} onClose={vi.fn()} />);
  const label = screen.getByText('版本标签（可选）');
  expect(label.closest('details')?.open).toBe(false);
  fireEvent.click(label);
  const field = screen.getByRole('textbox', { name: '版本标签' });
  expect(field).toHaveProperty('required', false);
  expect(field).toHaveProperty('value', '');
  fireEvent.change(field, { target: { value: 'invalid label' } });
  expect(screen.getByRole('alert').textContent).toContain('48');
  fireEvent.change(field, { target: { value: 'v2.7.0' } });
  expect(screen.queryByRole('alert')).toBeNull();
});

it('keeps the draft and previous folder when the directory chooser is cancelled', async () => {
  const onClose = vi.fn();
  render(<PublishDialog projects={[]} local onRefresh={vi.fn()} onOpen={vi.fn()} onClose={onClose} />);
  const name = screen.getByLabelText<HTMLInputElement>('项目标识');
  fireEvent.change(name, { target: { value: 'demo-cloud' } });
  const input = screen.getByLabelText('选择站点目录');
  const file = Object.defineProperty(new File(['<html></html>'], 'index.html'), 'webkitRelativePath', {
    value: 'dist/index.html',
  });
  fireEvent.change(input, { target: { files: [file] } });
  expect(await screen.findByText('dist')).toBeTruthy();

  fireEvent(input, new Event('cancel', { bubbles: true }));
  expect(onClose).not.toHaveBeenCalled();
  expect(name.value).toBe('demo-cloud');
  expect(screen.getByText('dist')).toBeTruthy();

  fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true }));
  expect(onClose).toHaveBeenCalledOnce();
});
