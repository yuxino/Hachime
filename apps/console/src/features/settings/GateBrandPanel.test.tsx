// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setLocale } from '../../i18n/locale';
import GateBrandPanel from './GateBrandPanel';

const plain = { theme: 'plain', layout: 'card', accent: '#202124', title: '', subtitle: '', titleEn: '', subtitleEn: '', logo: '' };
const ok = (data: unknown) => Response.json({ code: 0, data });
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const fetcher = vi.fn<typeof fetch>();
function mount(initial: unknown = { brand: null }) {
  vi.stubGlobal('fetch', fetcher);
  fetcher.mockResolvedValueOnce(ok(initial));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onDirtyChange = vi.fn();
  const panel = (project: string) => <QueryClientProvider client={client}><GateBrandPanel project={project} onDirtyChange={onDirtyChange} /></QueryClientProvider>;
  const view = render(panel('sora'));
  return { onDirtyChange, switchTo: (project: string) => view.rerender(panel(project)) };
}
const button = (name: string) => screen.getByRole('button', { name });
const field = (name: string) => screen.getByRole('textbox', { name });
const edit = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
const preview = () => within(screen.getByRole('figure', { name: '本地预览' }));

afterEach(() => { cleanup(); fetcher.mockReset(); vi.unstubAllGlobals(); setLocale('zh-CN'); });

describe('project sign-in design', () => {
  it('previews both languages locally and writes only the reviewed appearance', async () => {
    const { onDirtyChange } = mount({ brand: null, sso: 'required' });
    await screen.findByRole('figure');
    expect(fetcher.mock.calls[0][0]).toBe('/api/v1/releases/projects/sora/gate-brand');
    expect(button('保存外观')).toHaveProperty('disabled', true);
    expect(screen.getByText(/由服务器管理/)).toBeTruthy();
    expect(preview().getByText('访问验证')).toBeTruthy();
    expect(preview().getByText('使用组织账号登录')).toBeTruthy();
    fireEvent.click(button('访问口令'));
    expect(preview().getByText('继续访问')).toBeTruthy();
    expect(preview().queryByText('使用组织账号登录')).toBeNull();
    expect(preview().queryByRole('textbox')).toBeNull();
    expect(document.querySelector('input[type=password],iframe,a[href]')).toBeNull();
    fireEvent.click(button('小猫'));
    fireEvent.click(button('分栏'));
    edit('中文标题', '仅限成员');
    expect(preview().getByText('仅限成员')).toBeTruthy();
    fireEvent.click(button('English'));
    expect(preview().getByText('Access verification')).toBeTruthy();
    edit('英文标题', 'Members');
    expect(preview().getByText('Members')).toBeTruthy();
    edit('主题色', '#003399');
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    expect(fetcher).toHaveBeenCalledOnce();
    const brand = { ...plain, theme: 'cat', layout: 'split', accent: '#003399', title: '仅限成员', titleEn: 'Members' };
    fetcher.mockResolvedValueOnce(ok({ brand }));
    fireEvent.click(button('保存外观'));
    await screen.findByText('门禁外观已保存。');
    const [path, init] = fetcher.mock.calls[1];
    expect(path).toBe('/api/v1/releases/projects/sora/gate-brand');
    expect(init?.method).toBe('PUT');
    expect(JSON.parse(String(init?.body))).toEqual({ brand });
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
    expect(screen.getByText(/由服务器管理/)).toBeTruthy();
  });

  it('keeps reset reversible until saving and never writes the default as a custom brand', async () => {
    mount({ brand: { ...plain, title: '访问团队站点' } });
    await screen.findByText('访问团队站点');
    fireEvent.click(button('恢复默认'));
    expect(preview().getByText('访问验证')).toBeTruthy();
    fireEvent.click(button('取消'));
    expect(preview().getByText('访问团队站点')).toBeTruthy();
    expect(fetcher).toHaveBeenCalledOnce();
    fetcher.mockResolvedValueOnce(ok({ brand: null }));
    fireEvent.click(button('恢复默认'));
    fireEvent.click(button('保存外观'));
    await screen.findByText('门禁外观已保存。');
    expect(JSON.parse(String(fetcher.mock.calls[1][1]?.body))).toEqual({ brand: null });
  });

  it('validates plain text, Unicode lengths and accent values across languages', async () => {
    mount();
    await screen.findByRole('figure');
    edit('中文标题', '𠮷'.repeat(48));
    expect(button('保存外观')).toHaveProperty('disabled', false);
    for (const title of ['𠮷'.repeat(49), '<svg>', 'hello\u202e']) {
      edit('中文标题', title);
      expect(button('保存外观')).toHaveProperty('disabled', true);
    }
    edit('中文标题', '保留');
    edit('中文说明', '文'.repeat(141));
    fireEvent.click(button('English'));
    expect(button('保存外观')).toHaveProperty('disabled', true);
    fireEvent.click(button('中文'));
    edit('中文说明', '文'.repeat(140));
    edit('主题色', 'red');
    expect(button('保存外观')).toHaveProperty('disabled', true);
    edit('主题色', '#123456');
    expect(button('保存外观')).toHaveProperty('disabled', false);
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('accepts a local static PNG and rejects oversized or disguised uploads without replacing it', async () => {
    mount();
    await screen.findByRole('figure');
    const upload = (data: Uint8Array<ArrayBuffer>, type = 'image/png') => fireEvent.change(screen.getByLabelText('上传 PNG 图标'), {
      target: { files: [new File([data], 'logo.png', { type })] },
    });
    const bytes = Uint8Array.from(atob(png), c => c.charCodeAt(0));
    upload(bytes);
    const logo = await preview().findByAltText('自定义图标');
    expect(logo.getAttribute('src')).toBe('data:image/png;base64,' + png);
    const oversized = bytes.slice();
    new DataView(oversized.buffer).setUint32(16, 513);
    for (const invalid of [oversized, new Uint8Array(32769), new TextEncoder().encode('<svg/>')]) {
      upload(invalid);
      expect((await screen.findByRole('alert')).textContent).toContain('PNG');
      expect(logo.getAttribute('src')).toBe('data:image/png;base64,' + png);
    }
    fireEvent.click(button('移除图标'));
    expect(preview().queryByAltText('自定义图标')).toBeNull();
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('rejects unsafe server logo URLs and lets the user retry loading', async () => {
    mount({ brand: { ...plain, logo: 'https://elsewhere.test/track.png' } });
    await screen.findByRole('alert');
    expect(document.querySelector('img')).toBeNull();
    expect(screen.queryByRole('button', { name: '保存外观' })).toBeNull();
    fetcher.mockResolvedValueOnce(ok({ brand: null }));
    fireEvent.click(button('重试'));
    await screen.findByRole('figure');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('keeps the draft after a failed save, then resets all state when switching projects', async () => {
    const { switchTo } = mount();
    await screen.findByRole('figure');
    edit('中文标题', '保留草稿');
    fetcher.mockResolvedValueOnce(Response.json({ code: 400, message: 'PRIVATE TRACE' }, { status: 400 }));
    fireEvent.click(button('保存外观'));
    expect((await screen.findByRole('alert')).textContent).not.toContain('PRIVATE TRACE');
    expect(field('中文标题')).toHaveProperty('value', '保留草稿');
    fetcher.mockResolvedValueOnce(ok({ brand: null }));
    switchTo('demo');
    await waitFor(() => expect(field('中文标题')).toHaveProperty('value', ''));
    expect(fetcher.mock.calls.at(-1)?.[0]).toBe('/api/v1/releases/projects/demo/gate-brand');
    act(() => setLocale('en'));
    expect(screen.getByRole('heading', { name: 'Sign-in design' })).toBeTruthy();
    expect(button('Save design')).toHaveProperty('disabled', true);
  });

  it('requires a fresh read after a lost response before another write', async () => {
    mount();
    await screen.findByRole('figure');
    edit('中文标题', '团队入口');
    fetcher.mockRejectedValueOnce(new TypeError('network'));
    fireEvent.click(button('保存外观'));
    expect((await screen.findByRole('alert')).textContent).toContain('保存结果尚未确认');
    expect(button('保存外观')).toHaveProperty('disabled', true);
    expect(fetcher).toHaveBeenCalledTimes(2);
    fetcher.mockResolvedValueOnce(ok({ brand: { ...plain, title: '团队入口' } }));
    fireEvent.click(button('重新读取外观'));
    await screen.findByText('已与当前设置同步');
    expect(button('保存外观')).toHaveProperty('disabled', true);
    expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'PUT')).toHaveLength(1);
  });

  it('cancels a pending save on a project change and never applies its late response to the new project', async () => {
    const { switchTo } = mount();
    await screen.findByRole('figure');
    edit('中文标题', '旧项目');
    let finish!: (value: Response) => void;
    fetcher.mockReturnValueOnce(new Promise(done => { finish = done; }));
    fireEvent.click(button('保存外观'));
    expect(button('保存外观')).toHaveProperty('disabled', true);
    fetcher.mockResolvedValueOnce(ok({ brand: { ...plain, title: '新项目' } }));
    switchTo('new-site');
    expect(fetcher.mock.calls[1][1]?.signal?.aborted).toBe(true);
    await act(async () => finish(ok({ brand: { ...plain, title: '旧项目' } })));
    await screen.findByText('新项目');
    expect(field('中文标题')).toHaveProperty('value', '新项目');
    expect(screen.queryByText('门禁外观已保存。')).toBeNull();
  });
});
