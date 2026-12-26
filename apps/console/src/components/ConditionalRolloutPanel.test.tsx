// @vitest-environment jsdom

import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectReleasePolicy, ReleaseBuild } from '../types';
import ConditionalRolloutPanel from './ConditionalRolloutPanel';
import { ApiError } from '../utils/api';
import { setLocale } from '../i18n/locale';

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

afterEach(() => { cleanup(); setLocale('zh-CN'); });

const canary: ProjectReleasePolicy = {
  ...policy,
  rules: { schemaVersion: 1, groups: [{
    id: 'existing-bucket', name: '试用人群', enabled: true, match: 'all', action: 'candidate',
    conditions: [{ source: 'percentage', percent: 25 }],
  }] },
};

describe('percentage rollout', () => {
  it('keeps the live split and evidence pinned to the saved policy while editing a draft', () => {
    const { onSave } = renderPanel(canary, { comparisonSlot: <span>Saved cohorts</span> });
    fireEvent.click(screen.getByRole('button', { name: '50%' }));
    expect(screen.getByText('候选目标 25%')).toBeTruthy();
    expect(screen.getByText('Saved cohorts')).toBeTruthy();
    expect(screen.getByText(/草稿尚未生效/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '还原' }));
    expect(screen.queryByText(/草稿尚未生效/)).toBeNull();
    expect(onSave).not.toHaveBeenCalled();
  });

  it('does not show prior candidate evidence when selecting a new draft without a saved target', () => {
    renderPanel({ ...canary, enabled: false, candidateBuildId: null }, { comparisonSlot: <span>Other releases</span> });
    fireEvent.change(screen.getByLabelText('按比例发布的候选版本'), { target: { value: '12' } });
    expect(screen.getByText('候选流量 0%')).toBeTruthy();
    expect(screen.queryByText('Other releases')).toBeNull();
    expect(screen.getByText(/草稿尚未生效/)).toBeTruthy();
  });

  it('disambiguates equally named releases in the live split and promotion review', () => {
    renderPanel(canary, { builds: builds.slice(0, 2).map((build, index) => ({
      ...build, versionLabel: 'Dawn', previewId: (index ? 'a' : 'b').repeat(24),
    })) });
    expect(screen.getByText('线上 Dawn · bbbbbbbbbb')).toBeTruthy();
    expect(screen.getByText('候选 Dawn · aaaaaaaaaa')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '全量发布 Dawn' }));
    const review = screen.getByRole('dialog').textContent;
    expect(review).toContain('Dawn · bbbbbbbbbb');
    expect(review).toContain('Dawn · aaaaaaaaaa');
  });

  it('re-renders the last rollout result when changing the console language', async () => {
    const { onSave } = renderPanel(canary);
    fireEvent.click(screen.getByRole('button', { name: '50%' }));
    fireEvent.click(screen.getByRole('button', { name: '更新灰度比例' }));
    fireEvent.click(screen.getByRole('button', { name: '确认应用比例' }));
    await screen.findByText('灰度目标已更新为 50%。');
    act(() => setLocale('en'));
    expect(screen.getByText('Rollout target updated to 50%.')).toBeTruthy();
    act(() => setLocale('zh-CN'));
    expect(screen.getByText('灰度目标已更新为 50%。')).toBeTruthy();
    expect(onSave).toHaveBeenCalledOnce();
  });
  it('reviews both versions and requires explicit adoption and cache confirmation before starting', async () => {
    const { onSave } = renderPanel({
      ...policy, buildMode: 'immediate', candidateBuildId: null, enabled: false, rules: { schemaVersion: 1, groups: [] },
    });
    fireEvent.change(screen.getByLabelText('按比例发布的候选版本'), { target: { value: '12' } });
    fireEvent.click(screen.getByRole('button', { name: '25%' }));
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '按比例开始灰度' }));
    const dialog = screen.getByRole('dialog', { name: '确认按比例灰度' });
    expect(dialog.textContent).toMatch(/v11.*v12.*25%/);
    const apply = within(dialog).getByRole('button', { name: '确认应用比例' });
    expect(apply).toHaveProperty('disabled', true);
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /我确认开启候选发布/ }));
    expect(apply).toHaveProperty('disabled', true);
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /我已完成上线前缓存检查/ }));
    fireEvent.click(apply);
    await waitFor(() => expect(onSave).toHaveBeenCalledExactlyOnceWith({
      expectedRevision: 7, enabled: true, buildMode: 'stage', candidateBuildId: 12,
      rules: { schemaVersion: 1, groups: [expect.objectContaining({
        enabled: true, action: 'candidate', conditions: [{ source: 'percentage', percent: 25 }],
      })] },
    }));
  });

  it('updates just the percentage and keeps 100% separate from promotion', async () => {
    const { onSave, onPromote } = renderPanel(canary);
    const slider = screen.getByRole('slider', { name: '候选流量比例' });
    expect(slider).toHaveProperty('value', '25');
    expect(slider).toHaveProperty('min', '1');
    expect(slider).toHaveProperty('max', '100');
    fireEvent.change(slider, { target: { value: '100' } });
    expect(screen.getByText(/全量发布才会替换线上版/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '更新灰度比例' }));
    expect(screen.getByRole('dialog').textContent).toContain('100% 仍是灰度');
    fireEvent.click(screen.getByRole('button', { name: '确认应用比例' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledExactlyOnceWith({
      expectedRevision: 7, enabled: true, buildMode: 'stage', candidateBuildId: 12,
      rules: { schemaVersion: 1, groups: [{ ...canary.rules.groups[0], conditions: [{ source: 'percentage', percent: 100 }] }] },
    }));
    expect(onPromote).not.toHaveBeenCalled();
  });

  it('stops at zero with the existing pause endpoint, without writing a zero-percent rule', async () => {
    const { onPause, onSave } = renderPanel(canary);
    fireEvent.click(screen.getByRole('button', { name: /停止灰度.*0%/ }));
    expect(onPause).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '确认暂停' }));
    await waitFor(() => expect(onPause).toHaveBeenCalledExactlyOnceWith({ expectedRevision: 7 }));
    expect(onSave).not.toHaveBeenCalled();
  });

  it('never replaces advanced rules, even when the extra group is disabled', () => {
    renderPanel({ ...canary, rules: { schemaVersion: 1, groups: [...canary.rules.groups, { ...policy.rules.groups[0], enabled: false }] } });
    expect(screen.queryByRole('slider')).toBeNull();
    expect(screen.getByText(/已保留高级规则/)).toBeTruthy();
    expect(document.querySelector('[style*="72%"]')).toBeNull();
  });

  it('blocks stale resubmission after a revision conflict and offers a fresh read', async () => {
    const onRefresh = vi.fn();
    const onSave = vi.fn().mockRejectedValue(new ApiError('backend trace', 409));
    renderPanel(canary, { onRefresh, onSave });
    fireEvent.click(screen.getByRole('button', { name: '50%' }));
    fireEvent.click(screen.getByRole('button', { name: '更新灰度比例' }));
    fireEvent.click(screen.getByRole('button', { name: '确认应用比例' }));
    expect((await screen.findByRole('alert')).textContent).toContain('策略已变化');
    expect(screen.getByRole('button', { name: '确认应用比例' })).toHaveProperty('disabled', true);
    fireEvent.click(screen.getByRole('button', { name: '刷新策略' }));
    expect(onRefresh).toHaveBeenCalledOnce();
    expect(onSave).toHaveBeenCalledOnce();
  });

  it.each([
    [new ApiError('trace', 409, { reason: 'artifact_mismatch' }), '候选版本的文件不完整'],
    [new ApiError('trace', 403), '管理员密钥'],
    [new ApiError('trace', 0, null, true), '避免重复提交'],
  ] as const)('does not blindly repeat an unauthorized or unconfirmed write', async (reason, prompt) => {
    const onSave = vi.fn().mockRejectedValue(reason);
    renderPanel(canary, { onSave });
    fireEvent.click(screen.getByRole('button', { name: '10%' }));
    fireEvent.click(screen.getByRole('button', { name: '更新灰度比例' }));
    fireEvent.click(screen.getByRole('button', { name: '确认应用比例' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(prompt);
    expect(alert.textContent).not.toContain('trace');
    expect(screen.getByRole('button', { name: '确认应用比例' })).toHaveProperty('disabled', true);
    expect(onSave).toHaveBeenCalledOnce();
  });

  it('binds the reviewed percentage to the original policy and cancels if the policy changes', async () => {
    const props = { policy: canary, builds, onSave: vi.fn(), onPause: vi.fn(), onResume: vi.fn(), onPromote: vi.fn(), onDiscard: vi.fn() };
    const view = render(<ConditionalRolloutPanel {...props} />);
    fireEvent.click(screen.getByRole('button', { name: '50%' }));
    fireEvent.click(screen.getByRole('button', { name: '更新灰度比例' }));
    view.rerender(<ConditionalRolloutPanel {...props} policy={{ ...policy, revision: 8 }} />);
    fireEvent.click(screen.getByRole('button', { name: '确认应用比例' }));
    expect((await screen.findByRole('alert')).textContent).toContain('策略已变化');
    expect(props.onSave).not.toHaveBeenCalled();
  });

  it('shows a preselected tagged candidate without exposing the internal ID or starting a rollout', () => {
    const previewId = 'fedcba9876543210abcdef12';
    const onPreselectConsumed = vi.fn();
    const { onSave } = renderPanel({ ...canary, enabled: false, candidateBuildId: null }, {
      builds: [builds[0], { ...builds[1], id: 345678, versionLabel: 'v3.1.0', previewId }],
      preselectedCandidateId: 345678, onPreselectConsumed,
    });
    expect(screen.getByLabelText('按比例发布的候选版本')).toHaveProperty('value', previewId);
    expect(screen.getByRole('option', { name: /v3.1.0 · fedcba9876/ })).toBeTruthy();
    expect(document.body.innerHTML).not.toContain('345678');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onPreselectConsumed).toHaveBeenCalledOnce();
    expect(onSave).not.toHaveBeenCalled();
  });
});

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
    const preset = screen.getByRole('button', { name: '预览链接 ?preview=yes' });
    preset.focus();
    fireEvent.click(preset);
    const advanced = screen.getByRole('button', { name: '编辑高级规则' });
    expect(document.activeElement).toBe(advanced);
    expect(fireEvent.keyDown(advanced, { key: 'Escape' })).toBe(false);
    const confirm = screen.getByRole('alertdialog');
    expect(confirm.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(document.activeElement).toBe(advanced);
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

  it('uses English punctuation in the promotion dialog for a named candidate', () => {
    setLocale('en');
    renderPanel(policy, { builds: [builds[0], { ...builds[1], versionLabel: 'Dawn' }] });
    fireEvent.click(screen.getByRole('button', { name: 'Promote Dawn' }));
    expect(screen.getByRole('dialog').querySelector('h2')?.textContent).toBe('Promote Dawn?');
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
