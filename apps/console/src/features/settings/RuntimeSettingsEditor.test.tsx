// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectRuntimeSettings } from '../../types';
import { RuntimeSettingsEditor } from './RuntimeSettingsEditor';

const settings: ProjectRuntimeSettings = {
  routingMode: 'history', indexFile: 'index.html', assetPrefixes: ['/assets/'],
  accessPolicy: 'public', displayName: 'Hachime', description: null,
};
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function mount(onSave = vi.fn().mockResolvedValue(undefined)) {
  const onDirtyChange = vi.fn();
  const props = { settings, busy: false, onSave, onDirtyChange };
  const view = render(<RuntimeSettingsEditor {...props} />);
  fireEvent.click(screen.getByText('高级设置 · 入口与静态资源'));
  return { ...view, props, onSave, onDirtyChange };
}

describe('RuntimeSettingsEditor', () => {
  it('makes clear that an environment always requires a preview link, even with no passcode', () => {
    render(<RuntimeSettingsEditor settings={settings} busy={false} isEnvironment onSave={vi.fn()} onDirtyChange={vi.fn()} />);
    expect(screen.getByRole('radio', { name: '无需口令' })).toHaveProperty('checked', true);
    expect(screen.getByRole('radio', { name: '口令门禁' })).toBeTruthy();
    expect(screen.getByText('环境授权')).toBeTruthy();
    expect(screen.queryByText('公开访问')).toBeNull();
  });
  it('shows all independent checks, scopes an offline draft and saves only the runtime policy', async () => {
    const onSave = vi.fn(async () => {});
    render(<RuntimeSettingsEditor settings={settings} busy={false} isEnvironment sso="required" onSave={onSave} onDirtyChange={vi.fn()} />);
    const current = screen.getByLabelText('站点访问要求');
    expect(current.textContent).toContain('环境授权组织登录');
    fireEvent.click(screen.getByRole('radio', { name: '口令门禁' }));
    expect(current.textContent).toContain('环境授权组织登录实例共享口令');
    expect(current.textContent).toContain('保存后');
    expect(screen.queryByText('公开访问')).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: '已下线' }));
    expect(current.textContent).toContain('暂停站点和版本预览');
    expect(screen.queryByText('实例共享口令')).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: '无需口令' }));
    expect(current.textContent).toContain('组织登录');
    expect(screen.queryByText('环境授权')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: '口令门禁' }));
    fireEvent.click(screen.getByRole('button', { name: '保存设置' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({
      routingMode: settings.routingMode, indexFile: settings.indexFile, assetPrefixes: settings.assetPrefixes, accessPolicy: 'passcode',
    }));
  });

  it('does not present an unknown server policy as public', () => {
    render(<RuntimeSettingsEditor settings={settings} busy={false} onSave={vi.fn()} onDirtyChange={vi.fn()} />);
    expect(screen.getByText(/组织登录要求尚未确认/)).toBeTruthy();
    expect(screen.queryByText('公开访问')).toBeNull();
    expect(screen.queryByText('环境授权')).toBeNull();
  });

  it.each(['   ', '../private.html', 'https://elsewhere.test/index.html', 'index.html?mode=1', 'index.html#section', 'folder\\index.html'])(
    'rejects the invalid entry path %s locally and preserves the entered draft', async value => {
      const { onSave, onDirtyChange } = mount();
      const input = screen.getByRole('textbox', { name: '入口文件' });
      fireEvent.change(input, { target: { value } });
      fireEvent.click(screen.getByRole('button', { name: '保存设置' }));
      expect(await screen.findByRole('alert')).toHaveProperty('textContent', expect.stringContaining('入口文件必须是站点内的文件路径'));
      expect(onSave).not.toHaveBeenCalled();
      expect((input as HTMLInputElement).value).toBe(value);
      expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    },
  );

  it.each(['/assets/../private/', 'https://cdn.test/assets/', '/assets/?query=1', '/assets/\\nested'])('rejects the invalid resource prefix %s before saving', async value => {
    const { onSave } = mount();
    fireEvent.change(screen.getByRole('textbox', { name: /^静态资源前缀/ }), { target: { value } });
    fireEvent.click(screen.getByRole('button', { name: '保存设置' }));
    expect((await screen.findByRole('alert')).textContent).toContain('资源前缀请填写站点内路径');
    expect(onSave).not.toHaveBeenCalled();
  });

  it('normalizes a valid entry and duplicate prefixes while preserving routing and access choices', async () => {
    const { onSave, onDirtyChange, rerender, props } = mount();
    fireEvent.click(screen.getByRole('radio', { name: /静态文件 static/ }));
    fireEvent.click(screen.getByRole('radio', { name: '口令门禁' }));
    fireEvent.change(screen.getByRole('textbox', { name: '入口文件' }), { target: { value: ' /docs/start.html ' } });
    fireEvent.change(screen.getByRole('textbox', { name: /^静态资源前缀/ }), { target: { value: ' /assets/ \n\n/fonts/\n/assets/\n' } });
    fireEvent.click(screen.getByRole('button', { name: '保存设置' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledOnce());
    expect(onSave).toHaveBeenCalledWith({ routingMode: 'static', accessPolicy: 'passcode', indexFile: 'docs/start.html', assetPrefixes: ['/assets/', '/fonts/'] });
    rerender(<RuntimeSettingsEditor {...props} settings={{ ...settings, routingMode: 'static', accessPolicy: 'passcode', indexFile: 'docs/start.html', assetPrefixes: ['/assets/', '/fonts/'] }} />);
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false));
    expect(screen.getByRole('status').textContent).toBe('运行设置已保存');
    expect(screen.getByRole('button', { name: '保存设置' }).hasAttribute('disabled')).toBe(true);
  });

  it('keeps all changed settings after a rejected save and retries the same draft', async () => {
    const onSave = vi.fn().mockRejectedValueOnce(new Error('运行设置暂时无法保存')).mockResolvedValueOnce(undefined);
    const { onDirtyChange } = mount(onSave);
    fireEvent.click(screen.getByRole('radio', { name: /Hash 路由 hash/ }));
    fireEvent.click(screen.getByRole('radio', { name: '口令门禁' }));
    fireEvent.change(screen.getByRole('textbox', { name: '入口文件' }), { target: { value: 'app.html' } });
    fireEvent.change(screen.getByRole('textbox', { name: /^静态资源前缀/ }), { target: { value: '/static/' } });
    fireEvent.click(screen.getByRole('button', { name: '保存设置' }));
    expect((await screen.findByRole('alert')).textContent).toBe('运行设置暂时无法保存');
    expect((screen.getByRole('radio', { name: /Hash 路由 hash/ }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole('radio', { name: '口令门禁' }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole('textbox', { name: '入口文件' }) as HTMLInputElement).value).toBe('app.html');
    expect((screen.getByRole('textbox', { name: /^静态资源前缀/ }) as HTMLTextAreaElement).value).toBe('/static/');
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    expect(screen.getByRole('status').textContent).toBe('有未保存的修改');
    fireEvent.click(screen.getByRole('button', { name: '保存设置' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(2));
    expect(onSave.mock.calls[1]).toEqual(onSave.mock.calls[0]);
  });

  it('disables changes during a save and restores the original settings on explicit reset', async () => {
    const { rerender, props, onSave, onDirtyChange } = mount();
    fireEvent.change(screen.getByRole('textbox', { name: '入口文件' }), { target: { value: 'app.html' } });
    rerender(<RuntimeSettingsEditor {...props} busy />);
    for (const control of [...screen.getAllByRole('radio'), ...screen.getAllByRole('textbox'), screen.getByRole('button', { name: '保存设置' }), screen.getByRole('button', { name: '还原' })]) {
      expect(control.hasAttribute('disabled')).toBe(true);
    }
    fireEvent.click(screen.getByRole('button', { name: '保存设置' }));
    expect(onSave).not.toHaveBeenCalled();
    rerender(<RuntimeSettingsEditor {...props} />);
    fireEvent.click(screen.getByRole('button', { name: '还原' }));
    expect((screen.getByRole('textbox', { name: '入口文件' }) as HTMLInputElement).value).toBe('index.html');
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false));
  });
});
