// @vitest-environment jsdom

import { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectReleasePolicy, ReleaseBuild } from '../types';
import ConditionalRolloutPanel from './ConditionalRolloutPanel';

const builds: ReleaseBuild[] = [
  {
    id: 11,
    version: 11,
    status: 'active',
    createdAt: '2026-08-22T00:00:00.000Z',
    activatedAt: '2026-08-22T00:05:00.000Z',
    isCurrent: true,
  },
  {
    id: 12,
    version: 12,
    status: 'uploaded',
    createdAt: '2026-08-23T00:00:00.000Z',
    activatedAt: null,
    isCurrent: false,
    versionUrl: 'https://mofu-v12.example.cn',
  },
  {
    id: 13,
    version: 10,
    status: 'active',
    createdAt: '2026-08-21T00:00:00.000Z',
    activatedAt: '2026-08-21T00:05:00.000Z',
    isCurrent: false,
    versionUrl: 'https://mofu-v10.example.cn',
  },
];

const policy: ProjectReleasePolicy = {
  project: 'mofu',
  buildMode: 'stage',
  enabled: true,
  revision: 7,
  candidateBuildId: 12,
  rules: {
    schemaVersion: 1,
    groups: [
      {
        id: 'office-exclusion',
        name: '办公室排除',
        enabled: true,
        match: 'any',
        action: 'stable',
        conditions: [{ source: 'ip', cidrs: ['10.0.0.0/8'] }],
      },
      {
        id: 'preview-link',
        name: '内部预览',
        enabled: true,
        match: 'all',
        action: 'candidate',
        conditions: [{ source: 'query', key: 'preview', operator: 'equals', value: 'yes' }],
      },
    ],
  },
};

function renderPanel(
  nextPolicy: ProjectReleasePolicy = policy,
  callbacks: Partial<React.ComponentProps<typeof ConditionalRolloutPanel>> = {},
) {
  const props = {
    policy: nextPolicy,
    builds,
    onSave: vi.fn().mockResolvedValue(undefined),
    onPause: vi.fn().mockResolvedValue(undefined),
    onResume: vi.fn().mockResolvedValue(undefined),
    onPromote: vi.fn().mockResolvedValue(undefined),
    onDiscard: vi.fn().mockResolvedValue(undefined),
    ...callbacks,
  };
  render(<ConditionalRolloutPanel {...props} />);
  return props;
}

function openSettingsFromMore() {
  fireEvent.click(screen.getByRole('button', { name: '更多操作' }));
  fireEvent.click(screen.getByRole('button', { name: '编辑分流' }));
}

afterEach(cleanup);

describe('ConditionalRolloutPanel', () => {
  it('shows one compact status card and keeps the rule form out of the page', () => {
    renderPanel();

    expect(screen.getByRole('heading', { name: '灰度发布' })).toBeTruthy();
    expect(screen.getByText('灰度中')).toBeTruthy();
    expect(screen.getByText('线上 v11')).toBeTruthy();
    expect(screen.getByText('候选 v12')).toBeTruthy();
    expect(screen.getByText('2 组访问条件')).toBeTruthy();
    expect(screen.getByRole('button', { name: '更多操作' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '编辑分流' })).toBeNull();
    expect(screen.queryByLabelText('内部预览的第 1 个条件的来源')).toBeNull();
    expect(screen.queryByRole('option', { name: 'v10 · 可发布' })).toBeNull();
  });

  it('opens advanced rules only on demand and saves them atomically', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    renderPanel(policy, { onSave });

    openSettingsFromMore();
    expect(screen.getByRole('dialog', { name: '设置灰度发布' })).toBeTruthy();
    expect(screen.getByRole('option', { name: 'v10 · 可发布' })).toBeTruthy();
    expect(screen.queryByLabelText('内部预览的第 1 个条件的来源')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '编辑高级规则' }));
    fireEvent.click(screen.getByRole('button', { name: '上移规则“内部预览”' }));
    fireEvent.click(screen.getByRole('button', { name: '保存设置' }));

    await waitFor(() => expect(onSave).toHaveBeenCalledOnce());
    const input = onSave.mock.calls[0]?.[0];
    expect(input.expectedRevision).toBe(7);
    expect(input.rules.groups.map((group: { id: string }) => group.id)).toEqual([
      'preview-link',
      'office-exclusion',
    ]);
  });

  it('adopts candidate publishing only after the explicit setup is saved', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const immediatePolicy = {
      ...policy,
      buildMode: 'immediate' as const,
      enabled: false,
      candidateBuildId: null,
    };
    renderPanel(immediatePolicy, { onSave });

    expect(screen.getByText('构建后自动上线')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '开启候选发布' }));
    const confirmAdoption = screen.getByRole('button', { name: '确认开启候选发布' });
    expect(confirmAdoption).toHaveProperty('disabled', true);
    fireEvent.change(screen.getByLabelText('候选版本'), { target: { value: '12' } });
    fireEvent.click(screen.getByRole('checkbox', { name: /我确认开启候选发布/ }));
    fireEvent.click(confirmAdoption);

    await waitFor(() => expect(onSave).toHaveBeenCalledOnce());
    expect(onSave.mock.calls[0]?.[0]).toMatchObject({
      buildMode: 'stage',
      candidateBuildId: 12,
      enabled: false,
      expectedRevision: 7,
    });
  });

  it('lets people inspect immediate-mode settings without implying an irreversible change', () => {
    const confirm = vi.spyOn(window, 'confirm');
    renderPanel({
      ...policy,
      buildMode: 'immediate',
      enabled: false,
      candidateBuildId: null,
    });

    fireEvent.click(screen.getByRole('button', { name: '开启候选发布' }));
    const dialog = screen.getByRole('dialog', { name: '设置灰度发布' });
    fireEvent.keyDown(dialog, { key: 'Escape' });

    expect(confirm).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: '设置灰度发布' })).toBeNull();
  });

  it('creates a useful preview-link rule without opening advanced settings', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    renderPanel({
      ...policy,
      enabled: false,
      candidateBuildId: null,
      rules: { schemaVersion: 1, groups: [] },
    }, { onSave });

    fireEvent.click(screen.getByRole('button', { name: '设置灰度' }));
    fireEvent.change(screen.getByLabelText('候选版本'), { target: { value: '12' } });
    fireEvent.click(screen.getByRole('button', { name: '预览链接 ?preview=yes' }));
    fireEvent.click(screen.getByRole('button', { name: '保存设置' }));

    await waitFor(() => expect(onSave).toHaveBeenCalledOnce());
    expect(onSave.mock.calls[0]?.[0]).toMatchObject({
      enabled: false,
      candidateBuildId: 12,
      rules: {
        groups: [{
          name: '预览链接',
          action: 'candidate',
          conditions: [{ source: 'query', key: 'preview', operator: 'equals', value: 'yes' }],
        }],
      },
    });
  });

  it('requires the cache isolation confirmation only when starting rollout', async () => {
    const onResume = vi.fn().mockResolvedValue(undefined);
    renderPanel({ ...policy, enabled: false }, { onResume });

    fireEvent.click(screen.getByRole('button', { name: '开始灰度' }));
    const confirm = screen.getByRole('button', { name: '确认开始灰度' });
    expect(confirm).toHaveProperty('disabled', true);

    fireEvent.click(screen.getByRole('checkbox', { name: /我已完成上线前缓存检查/ }));
    expect(confirm).toHaveProperty('disabled', false);
    fireEvent.click(confirm);

    await waitFor(() => expect(onResume).toHaveBeenCalledWith({ expectedRevision: 7 }));
  });

  it('keeps confirmation bound to the version and revision that were reviewed', async () => {
    const onResume = vi.fn().mockResolvedValue(undefined);
    const initialPolicy = { ...policy, enabled: false };
    const props = {
      policy: initialPolicy,
      builds,
      onSave: vi.fn().mockResolvedValue(undefined),
      onPause: vi.fn().mockResolvedValue(undefined),
      onResume,
      onPromote: vi.fn().mockResolvedValue(undefined),
      onDiscard: vi.fn().mockResolvedValue(undefined),
    };
    const view = render(<ConditionalRolloutPanel {...props} />);

    fireEvent.click(screen.getByRole('button', { name: '开始灰度' }));
    fireEvent.click(screen.getByRole('checkbox', { name: /我已完成上线前缓存检查/ }));

    view.rerender(
      <ConditionalRolloutPanel
        {...props}
        policy={{ ...initialPolicy, revision: 8, candidateBuildId: 13 }}
      />,
    );

    expect(screen.getByText(/命中访问条件的人会立即使用 v12/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '确认开始灰度' }));
    await waitFor(() => expect(onResume).toHaveBeenCalledWith({ expectedRevision: 7 }));
  });

  it('keeps full publish behind the version confirmation', async () => {
    const onPromote = vi.fn().mockResolvedValue(undefined);
    renderPanel(policy, { onPromote });

    fireEvent.click(screen.getByRole('button', { name: '全量发布 v12' }));
    const confirmButton = screen.getByRole('button', { name: '确认全量发布' });
    expect(confirmButton).toHaveProperty('disabled', true);

    fireEvent.change(screen.getByLabelText('输入 v12 确认'), { target: { value: 'v12' } });
    fireEvent.click(confirmButton);

    await waitFor(() => expect(onPromote).toHaveBeenCalledWith({ expectedRevision: 7 }));
  });

  it('keeps pause and discard available as confirmed secondary actions', async () => {
    const onPause = vi.fn().mockResolvedValue(undefined);
    const onDiscard = vi.fn().mockResolvedValue(undefined);
    renderPanel(policy, { onPause, onDiscard });

    fireEvent.click(screen.getByRole('button', { name: '更多操作' }));
    fireEvent.click(screen.getByRole('button', { name: '暂停灰度' }));
    fireEvent.click(screen.getByRole('button', { name: '确认暂停' }));
    await waitFor(() => expect(onPause).toHaveBeenCalledWith({ expectedRevision: 7 }));

    fireEvent.click(screen.getByRole('button', { name: '更多操作' }));
    fireEvent.click(screen.getByRole('button', { name: '结束灰度' }));
    fireEvent.click(screen.getByRole('button', { name: '确认结束灰度' }));
    await waitFor(() => expect(onDiscard).toHaveBeenCalledWith({ expectedRevision: 7 }));
  });

  it('moves focus to the new primary action when ending rollout removes More', async () => {
    function StatefulDiscardHarness() {
      const [currentPolicy, setCurrentPolicy] = useState(policy);
      return (
        <ConditionalRolloutPanel
          policy={currentPolicy}
          builds={builds}
          onSave={vi.fn().mockResolvedValue(undefined)}
          onPause={vi.fn().mockResolvedValue(undefined)}
          onResume={vi.fn().mockResolvedValue(undefined)}
          onPromote={vi.fn().mockResolvedValue(undefined)}
          onDiscard={async () => setCurrentPolicy((current) => ({
            ...current,
            enabled: false,
            revision: current.revision + 1,
            candidateBuildId: null,
            candidateBuild: null,
          }))}
        />
      );
    }
    render(<StatefulDiscardHarness />);

    fireEvent.click(screen.getByRole('button', { name: '更多操作' }));
    fireEvent.click(screen.getByRole('button', { name: '结束灰度' }));
    fireEvent.click(screen.getByRole('button', { name: '确认结束灰度' }));

    const newPrimaryAction = await screen.findByRole('button', { name: '设置灰度' });
    await waitFor(() => expect(document.activeElement).toBe(newPrimaryAction));
    expect(screen.queryByRole('button', { name: '更多操作' })).toBeNull();
  });

  it('does not offer bots as a candidate device inside advanced rules', () => {
    renderPanel();

    openSettingsFromMore();
    fireEvent.click(screen.getByRole('button', { name: '编辑高级规则' }));
    fireEvent.change(screen.getByLabelText('内部预览的第 1 个条件的来源'), {
      target: { value: 'device' },
    });

    expect(screen.getByRole('checkbox', { name: '手机' })).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: '机器人' })).toBeNull();
    expect(screen.getByText('机器人始终使用线上稳定版，不参与设备灰度条件。')).toBeTruthy();
  });

  it('keeps a failed confirmation visible and moves focus to the error', async () => {
    const onDiscard = vi.fn().mockRejectedValue(new Error('策略已经变化'));
    renderPanel(policy, { onDiscard });

    fireEvent.click(screen.getByRole('button', { name: '更多操作' }));
    fireEvent.click(screen.getByRole('button', { name: '结束灰度' }));
    fireEvent.click(screen.getByRole('button', { name: '确认结束灰度' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('策略已经变化');
    await waitFor(() => expect(document.activeElement).toBe(alert));
  });

  it('locks the whole settings form while a save is pending', async () => {
    let finishSave: (() => void) | undefined;
    const onSave = vi.fn(() => new Promise<void>((resolve) => {
      finishSave = resolve;
    }));
    renderPanel(policy, { onSave });

    openSettingsFromMore();
    fireEvent.click(screen.getByRole('button', { name: '编辑高级规则' }));
    fireEvent.click(screen.getByRole('button', { name: '上移规则“内部预览”' }));
    fireEvent.click(screen.getByRole('button', { name: '保存设置' }));

    const ruleName = screen.getByRole('textbox', { name: '第 1 个规则组的名称' });
    await waitFor(() => expect(ruleName.matches(':disabled')).toBe(true));
    finishSave?.();
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '设置灰度发布' })).toBeNull());
  });

  it('restores focus when the More menu closes with Escape', async () => {
    renderPanel();
    const trigger = screen.getByRole('button', { name: '更多操作' });
    fireEvent.click(trigger);
    expect(screen.getByRole('button', { name: '编辑分流' })).toBeTruthy();

    fireEvent.keyDown(document, { key: 'Escape' });

    await waitFor(() => expect(screen.queryByRole('button', { name: '编辑分流' })).toBeNull());
    expect(document.activeElement).toBe(trigger);
  });

  it('moves focus to a safe nearby control after deleting advanced rules', async () => {
    renderPanel();
    openSettingsFromMore();
    fireEvent.click(screen.getByRole('button', { name: '编辑高级规则' }));

    const previewName = screen.getByRole('textbox', { name: '第 2 个规则组的名称' });
    const previewGroup = previewName.closest('li');
    expect(previewGroup).toBeTruthy();
    fireEvent.click(within(previewGroup as HTMLElement).getByRole('button', {
      name: '删除内部预览的第 1 个条件',
    }));

    const addCondition = within(previewGroup as HTMLElement).getByRole('button', { name: '添加条件' });
    await waitFor(() => expect(document.activeElement).toBe(addCondition));
    fireEvent.click(within(previewGroup as HTMLElement).getByRole('button', {
      name: '删除规则“内部预览”',
    }));

    const remainingRuleName = screen.getByRole('textbox', { name: '第 1 个规则组的名称' });
    await waitFor(() => expect(document.activeElement).toBe(remainingRuleName));
    expect(screen.getByText('规则“内部预览”已删除。')).toBeTruthy();
  });

  it('closes the settings drawer with Escape and restores focus', async () => {
    renderPanel();
    const trigger = screen.getByRole('button', { name: '更多操作' });
    openSettingsFromMore();

    const dialog = screen.getByRole('dialog', { name: '设置灰度发布' });
    fireEvent.keyDown(dialog, { key: 'Escape' });

    await waitFor(() => expect(screen.queryByRole('dialog', { name: '设置灰度发布' })).toBeNull());
    expect(document.activeElement).toBe(trigger);
  });

  it('asks before discarding an unsaved settings draft', () => {
    renderPanel();
    openSettingsFromMore();
    fireEvent.click(screen.getByRole('button', { name: '编辑高级规则' }));
    fireEvent.click(screen.getByRole('button', { name: '上移规则“内部预览”' }));

    const dialog = screen.getByRole('dialog', { name: '设置灰度发布' });
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.getByRole('alertdialog')).toBeTruthy();
    expect(screen.getByText('放弃未保存的灰度设置？')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '继续编辑' }));
    expect(screen.getByRole('dialog', { name: '设置灰度发布' })).toBeTruthy();

    fireEvent.keyDown(dialog, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: '放弃修改' }));
    expect(screen.queryByRole('dialog', { name: '设置灰度发布' })).toBeNull();
  });
});
