// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setLocale } from '../../i18n/locale';
import type { ProjectOverview, ReleaseBuild } from '../../types';
import { clearAdminToken, saveAdminToken } from '../../utils/admin-session';
import { PublishDialog } from './PublishDialog';
import { ArtifactMismatch, confirmRelease, deployFolder, UnconfirmedRelease } from './browser-deploy';

vi.mock('./browser-deploy', async importOriginal => ({
  ...await importOriginal<typeof import('./browser-deploy')>(),
  deployFolder: vi.fn(),
  confirmRelease: vi.fn(),
}));

afterEach(() => {
  cleanup();
  clearAdminToken('admin-fixture');
  setLocale('zh-CN');
  vi.resetAllMocks();
});

const identity = { previewId: 'ab1234567890abcd12345678', versionLabel: 'spring' };
const liveUrl = 'https://demo.example.org/';
const build: ReleaseBuild = {
  ...identity, id: 14, project: 'demo', version: 5, status: 'active', isCurrent: true,
  liveUrl, versionUrl: 'https://pv-' + identity.previewId + '.example.org/',
  activatedAt: '2026-03-01T00:00:00Z', createdAt: '2026-03-01T00:00:00Z',
};
const prior: ProjectOverview = {
  project: 'demo', displayName: null, description: null, routingMode: 'history',
  indexFile: 'index.html', accessPolicy: 'public', buildMode: 'immediate',
  currentVersion: 4, currentVersionDomain: null, currentVersionUrl: null, currentStatus: 'active',
  liveUrl, liveDomain: 'demo.example.org', iconUrl: null,
  lastBuildVersion: 4, lastBuildStatus: 'active', lastBuildAt: null,
};

function mount(project?: ProjectOverview) {
  const onOpen = vi.fn();
  render(<PublishDialog projects={project ? [project] : []} project={project} local
    onRefresh={vi.fn()} onOpen={onOpen} onClose={vi.fn()} />);
  return onOpen;
}

function choose(...paths: string[]) {
  chooseFrom('dist', ...paths);
}

function chooseFrom(folder: string, ...paths: string[]) {
  const files = paths.map(path => Object.defineProperty(new File(['data'], path.split('/').at(-1)!), 'webkitRelativePath', {
    value: folder + '/' + path,
  }));
  fireEvent.change(screen.getByLabelText('选择站点目录'), { target: { files } });
}

async function fill() {
  const name = screen.getByLabelText<HTMLInputElement>('项目标识');
  if (!name.readOnly) fireEvent.change(name, { target: { value: 'demo' } });
  choose('index.html', 'assets/main.js');
  fireEvent.change(screen.getByLabelText('发布密钥'), { target: { value: 'release-fixture' } });
  await waitFor(() => expect(document.querySelector('button[type=submit]')).toHaveProperty('disabled', false));
}

describe('first deploy', () => {
  it('deploys a replacement folder under its own suggested project ID', async () => {
    mount();
    vi.mocked(deployFolder).mockResolvedValueOnce(build);
    chooseFrom('Old Site', 'index.html');
    expect(screen.getByLabelText('项目标识')).toHaveProperty('value', 'old-site');
    chooseFrom('Demo', 'index.html');
    fireEvent.change(screen.getByLabelText('发布密钥'), { target: { value: 'release-fixture' } });
    const submit = screen.getByRole('button', { name: '上传并发布' });
    await waitFor(() => expect(submit).toHaveProperty('disabled', false));
    fireEvent.click(submit);
    await waitFor(() => expect(deployFolder).toHaveBeenCalledOnce());
    const [slug, folder] = vi.mocked(deployFolder).mock.calls[0];
    expect([slug, folder.name]).toEqual(['demo', 'Demo']);
  });

  it('does not carry an inferred project ID into a generic build directory or its CLI command', async () => {
    mount();
    chooseFrom('Old Site', 'index.html');
    choose('index.html');
    await screen.findByText('dist');
    expect(screen.getByLabelText('项目标识')).toHaveProperty('value', '');
    expect(screen.getByRole('button', { name: '上传并发布' })).toHaveProperty('disabled', true);
    fireEvent.click(screen.getByRole('button', { name: '命令行' }));
    expect(screen.queryByDisplayValue(/--project/)).toBeNull();
  });

  it('removes the old folder suggestion if the replacement has no entry file', async () => {
    mount();
    chooseFrom('Old Site', 'index.html');
    chooseFrom('Bad Build', 'app.js');
    await screen.findByText(/缺少入口/);
    expect(screen.getByLabelText('项目标识')).toHaveProperty('value', '');
    expect(deployFolder).not.toHaveBeenCalled();
  });

  it.each([undefined, prior])('preserves explicit project IDs when the folder changes', async project => {
    mount(project);
    const field = screen.getByLabelText<HTMLInputElement>('项目标识');
    if (!project) fireEvent.change(field, { target: { value: 'demo' } });
    chooseFrom('Demo', 'index.html');
    chooseFrom('Other', 'index.html');
    await screen.findByText('Other');
    expect(field.value).toBe('demo');
    expect(deployFolder).not.toHaveBeenCalled();
  });

  it.each([undefined, prior])('keeps a one-off preview private and opens sharing only on request', async project => {
    saveAdminToken('admin-fixture');
    vi.mocked(deployFolder).mockResolvedValueOnce({ ...build, isCurrent: false, status: 'uploaded', activatedAt: null });
    mount(project);
    await fill();
    const toggle = screen.getByLabelText('本次仅预览');
    expect(toggle).toHaveProperty('checked', false);
    fireEvent.click(toggle);
    expect(screen.queryByText(/默认切换到新版本|首次发布默认公开/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '命令行' }));
    const cli = 'node ./.hachime-cli/node_modules/hachime/dist/cli.js';
    expect(screen.getByLabelText('3. 创建预览')).toHaveProperty('value', cli + ' deploy dist --project demo --preview');
    expect(screen.queryByLabelText('3. 在站点目录中发布')).toBeNull();
    expect(screen.getByRole('link', { name: 'GitHub Release' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '上传目录' }));
    fireEvent.change(screen.getByLabelText('发布密钥'), { target: { value: 'release-fixture' } });
    fireEvent.click(screen.getByRole('button', { name: '创建预览' }));
    await screen.findByRole('button', { name: '预览此版本' });
    expect(vi.mocked(deployFolder).mock.calls[0][5]).toBe(true);
    expect(screen.getByRole('button', { name: '手机调试' })).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.queryByText('生成分享链接')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '管理 spring 预览' }));
    expect(screen.getByText('生成分享链接')).toBeTruthy();
  });

  it('checks the selected entry before enabling upload and drops stale results on replacement', async () => {
    mount();
    await fill();
    const select = (html: string) => {
      const file = new File([html], 'index.html');
      fireEvent.change(screen.getByLabelText('选择站点目录'), { target: { files: [file] } });
    };
    select('<script src="/absent.js?secret=example"></script>');
    expect(await screen.findByText(/找不到入口引用的/)).toBeTruthy();
    expect(screen.getByText('仍要上传并发布')).toBeTruthy();
    expect(document.body.textContent).not.toContain('secret');
    select('<script src="late.js"></script>');
    select('');
    await screen.findByText(/是空文件/);
    expect(screen.queryByText(/late.js|absent.js/)).toBeNull();
    expect(screen.getByRole('button', { name: '上传并发布' })).toHaveProperty('disabled', true);
    expect(deployFolder).not.toHaveBeenCalled();
  });

  it('keeps missing path warnings and preview controls localized', async () => {
    setLocale('en');
    mount(prior);
    fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [new File(['<script src="/app.js"></script>'], 'index.html')] } });
    await screen.findByText(/missing.*build paths/);
    fireEvent.click(screen.getByLabelText('Preview only this time'));
    expect(screen.getByText('Create preview')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/\p{Script=Han}/u);
  });

  it('shows only actual upload paths and flags project files before publishing', () => {
    mount();
    choose('index.html', 'package.json', 'src/main.ts', '.env', 'node_modules/lib.js', '.well-known/assetlinks.json');
    expect(screen.getByText(/首次发布默认公开/)).toBeTruthy();
    expect(screen.getByText(/勿填管理员密钥/)).toBeTruthy();
    expect(screen.getByText(/已排除 2 个文件/)).toBeTruthy();
    expect(screen.getByText(/可能选中了源码目录/)).toBeTruthy();
    fireEvent.click(screen.getByText('待上传文件'));
    const files = screen.getByRole('list', { name: '待上传文件' });
    expect(files.textContent).toContain('.well-known/assetlinks.json');
    expect(files.textContent).toContain('src/main.ts');
    expect(files.textContent).not.toMatch(/\.env|node_modules/);
    expect(screen.getByText(/自动生成 meta.json/)).toBeTruthy();
    expect(deployFolder).not.toHaveBeenCalled();
  });

  it('keeps a large file list small and lets the user search without submitting', async () => {
    mount();
    await fill();
    choose('index.html', ...Array.from({ length: 300 }, (_, n) => 'assets/chunk-' + n + '.js'));
    fireEvent.click(screen.getByText('待上传文件'));
    expect(screen.getAllByRole('listitem').length).toBeLessThanOrEqual(10);
    const search = screen.getByRole('searchbox', { name: '查找文件路径' });
    fireEvent.change(search, { target: { value: 'CHUNK-298' } });
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(screen.getByText('assets/chunk-298.js')).toBeTruthy();
    expect(fireEvent.keyDown(search, { key: 'Enter' })).toBe(false);
    expect(deployFolder).not.toHaveBeenCalled();
    choose('index.html', 'different.js');
    expect(screen.queryByRole('searchbox')).toBeNull();
  });

  it('keeps first-time setup separate from a known project and opens the live URL only on activation', async () => {
    saveAdminToken('admin-fixture');
    vi.mocked(deployFolder).mockResolvedValueOnce(build);
    const onOpen = mount();
    await fill();
    expect(screen.queryByRole('link')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '上传并发布' }));
    const live = await screen.findByRole('link', { name: /打开站点/ });
    expect(live.getAttribute('href')).toBe(liveUrl);
    expect(screen.queryByRole('button', { name: '手机调试' })).toBeNull();
    expect(live.getAttribute('rel')).toContain('noopener');
    expect(screen.queryByText(/pv-|v5/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '查看版本' }));
    expect(onOpen).toHaveBeenCalledExactlyOnceWith('demo', 5, identity.previewId);
  });

  it('explains candidate mode and protects a private preview, even with a live URL in the response', async () => {
    vi.mocked(deployFolder).mockResolvedValueOnce({ ...build, isCurrent: false, status: 'uploaded', activatedAt: null });
    mount({ ...prior, buildMode: 'stage', accessPolicy: 'passcode' });
    await fill();
    expect(screen.queryByLabelText('本次仅预览')).toBeNull();
    expect(screen.getByText(/口令访问/)).toBeTruthy();
    expect(screen.getByText(/不切换线上版本/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '上传候选版本' }));
    await screen.findByRole('button', { name: '预览此版本' });
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByText(/尚未上线/)).toBeTruthy();
  });

  it('keeps a live environment behind a ticket even when its access policy is public', async () => {
    vi.mocked(deployFolder).mockResolvedValueOnce(build);
    mount({ ...prior, isEnvironment: true });
    await fill();
    expect(screen.getByText(/私密环境/)).toBeTruthy();
    expect(screen.queryByText(/公开访问|首次发布默认公开/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '上传并发布' }));
    await screen.findByRole('button', { name: '打开环境站点' });
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('does not promise activation with missing policy or surface links while offline', async () => {
    vi.mocked(deployFolder).mockResolvedValueOnce(build);
    mount({ ...prior, buildMode: undefined, accessPolicy: 'offline' });
    await fill();
    expect(screen.getByText(/发布方式未返回/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '按项目设置上传' }));
    expect(await screen.findByText(/恢复访问后/)).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it.each(['uploading', 'unconfirmed'])('ignores a late directory change while %s', async phase => {
    let interrupt!: (reason: Error) => void;
    vi.mocked(deployFolder).mockImplementationOnce(() => new Promise((_, reject) => { interrupt = reject; }));
    vi.mocked(confirmRelease).mockResolvedValueOnce(build);
    const onClose = vi.fn();
    render(<PublishDialog projects={[]} local onRefresh={vi.fn()} onOpen={vi.fn()} onClose={onClose} />);
    await fill();
    const canLeave = () => window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
    expect(canLeave()).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '上传并发布' }));
    expect(canLeave()).toBe(false);
    fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true }));
    expect(onClose).not.toHaveBeenCalled();
    if (phase === 'uploading') chooseFrom('late', 'index.html');
    interrupt(new UnconfirmedRelease(14, 5, '', identity));
    const retry = await screen.findByRole('button', { name: '重新确认版本' });
    expect(canLeave()).toBe(false);
    if (phase === 'unconfirmed') chooseFrom('invalid', 'no-entry.js');
    expect(retry).toHaveProperty('disabled', false);
    fireEvent.click(retry);
    await screen.findByRole('link', { name: /打开站点/ });
    expect(confirmRelease).toHaveBeenCalledExactlyOnceWith(14, 5, 'release-fixture', 2, expect.objectContaining(identity));
    expect(deployFolder).toHaveBeenCalledTimes(1);
    expect(canLeave()).toBe(true);
  });

  it('removes the unload warning when the dialog unmounts during confirmation recovery', async () => {
    vi.mocked(deployFolder).mockRejectedValueOnce(new UnconfirmedRelease(14, 5, '', identity));
    const view = render(<PublishDialog projects={[]} local onRefresh={vi.fn()} onOpen={vi.fn()} onClose={vi.fn()} />);
    await fill();
    fireEvent.click(screen.getByRole('button', { name: '上传并发布' }));
    await screen.findByRole('button', { name: '重新确认版本' });
    const canLeave = () => window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
    expect(canLeave()).toBe(false);
    view.unmount();
    expect(canLeave()).toBe(true);
  });

  it('keeps the reservation after an interrupted confirmation without sending the files twice', async () => {
    vi.mocked(deployFolder).mockRejectedValueOnce(new UnconfirmedRelease(14, 5, '', identity));
    vi.mocked(confirmRelease).mockResolvedValueOnce(build);
    mount();
    await fill();
    fireEvent.click(screen.getByRole('button', { name: '上传并发布' }));
    const retry = await screen.findByRole('button', { name: '重新确认版本' });
    expect(screen.getByText(/不会重复上传/)).toBeTruthy();
    expect(screen.getByLabelText('项目标识')).toHaveProperty('readOnly', true);
    fireEvent.click(retry);
    await screen.findByRole('link', { name: /打开站点/ });
    expect(deployFolder).toHaveBeenCalledTimes(1);
    expect(confirmRelease).toHaveBeenCalledExactlyOnceWith(14, 5, 'release-fixture', 2, expect.objectContaining(identity));
  });

  it('retains the site after a rejected upload and requires reselecting incomplete output', async () => {
    vi.mocked(deployFolder).mockRejectedValueOnce(new ArtifactMismatch('请重新选择目录上传。'));
    mount();
    await fill();
    fireEvent.click(screen.getByRole('button', { name: '上传并发布' }));
    await screen.findByRole('alert');
    expect(screen.getByLabelText('项目标识')).toHaveProperty('value', 'demo');
    expect(screen.getByRole('button', { name: '上传并发布' })).toHaveProperty('disabled', true);
    expect(screen.queryByText('待上传文件')).toBeNull();
    choose('index.html');
    expect(screen.queryByRole('alert')).toBeNull();
    await waitFor(() => expect(screen.getByRole('button', { name: '上传并发布' })).toHaveProperty('disabled', false));
  });

  it('keeps local storage failures actionable without suggesting cloud bucket settings', async () => {
    vi.mocked(deployFolder).mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce(build);
    mount();
    await fill();
    fireEvent.click(screen.getByRole('button', { name: '上传并发布' }));
    const error = await screen.findByRole('alert');
    expect(error.textContent).toContain('网关');
    expect(error.textContent).not.toContain('存储桶');
    expect(document.activeElement).toBe(error);
    fireEvent.click(screen.getByRole('button', { name: '上传并发布' }));
    await screen.findByRole('link', { name: /打开站点/ });
    expect(vi.mocked(deployFolder).mock.calls[0][1]).toBe(vi.mocked(deployFolder).mock.calls[1][1]);
  });

  it('never advertises a previously activated version as a fresh candidate', async () => {
    vi.mocked(deployFolder).mockResolvedValueOnce({ ...build, status: 'uploaded', isCurrent: false });
    mount(prior);
    await fill();
    fireEvent.click(screen.getByRole('button', { name: '上传并发布' }));
    await screen.findByText(/核对当前状态/);
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.queryByText(/候选版本尚未上线/)).toBeNull();
  });

  it('never offers links from another project or substitutes the storage URL for a site', async () => {
    vi.mocked(deployFolder).mockResolvedValueOnce({ ...build, project: 'other', publicUrl: 'https://bucket.invalid/' });
    const onOpen = mount();
    await fill();
    fireEvent.click(screen.getByRole('button', { name: '上传并发布' }));
    await screen.findByText(/核对当前状态/);
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.queryByRole('button', { name: '预览此版本' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '打开项目' }));
    expect(onOpen).toHaveBeenCalledExactlyOnceWith('demo');
  });

  it('uses English copy and never implies that a public policy bypasses organization sign-in', () => {
    setLocale('en');
    mount(prior);
    expect(screen.getByText(/organization sign-in/i)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/\p{Script=Han}/u);
  });
});
