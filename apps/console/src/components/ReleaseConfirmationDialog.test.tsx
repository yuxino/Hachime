// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReleaseBuild } from '../types';
import ReleaseConfirmationDialog from './ReleaseConfirmationDialog';

const build: ReleaseBuild = {
  id: 12,
  version: 12,
  status: 'uploaded',
  createdAt: '2026-08-23T00:00:00.000Z',
  activatedAt: null,
  isCurrent: false,
};

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

describe('ReleaseConfirmationDialog', () => {
  it('requires the exact version before confirming', () => {
    const onConfirm = vi.fn();
    render(
      <ReleaseConfirmationDialog
        build={build}
        pending={false}
        onCancel={vi.fn()}
        onConfirm={onConfirm}
      />,
    );

    const confirm = screen.getByRole('button', { name: '确认全量发布' });
    expect(confirm).toHaveProperty('disabled', true);
    fireEvent.change(screen.getByLabelText('输入 v12 确认'), { target: { value: 'v11' } });
    expect(confirm).toHaveProperty('disabled', true);
    fireEvent.change(screen.getByLabelText('输入 v12 确认'), { target: { value: 'v12' } });
    fireEvent.click(confirm);
    expect(onConfirm).toHaveBeenCalledOnce();
  });

  it('invalidates an entered version if the selected build changes', () => {
    const props = {
      pending: false,
      onCancel: vi.fn(),
      onConfirm: vi.fn(),
    };
    const { rerender } = render(<ReleaseConfirmationDialog {...props} build={build} />);
    fireEvent.change(screen.getByLabelText('输入 v12 确认'), { target: { value: 'v12' } });

    rerender(
      <ReleaseConfirmationDialog
        {...props}
        build={{ ...build, id: 13, version: 13 }}
      />,
    );

    expect(screen.getByLabelText('输入 v13 确认')).toHaveProperty('value', '');
    expect(screen.getByRole('button', { name: '确认全量发布' })).toHaveProperty('disabled', true);
  });

  it('focuses the version input, supports Escape and restores the trigger focus', () => {
    const trigger = document.createElement('button');
    document.body.append(trigger);
    trigger.focus();
    const onCancel = vi.fn();
    const { unmount } = render(
      <ReleaseConfirmationDialog
        build={build}
        pending={false}
        returnFocusTo={trigger}
        onCancel={onCancel}
        onConfirm={vi.fn()}
      />,
    );

    expect(document.activeElement).toBe(screen.getByLabelText('输入 v12 确认'));
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledOnce();
    unmount();
    expect(document.activeElement).toBe(trigger);
  });

  it('shows an action failure in the dialog and focuses the alert', async () => {
    const props = {
      build,
      pending: false,
      onCancel: vi.fn(),
      onConfirm: vi.fn(),
    };
    const { rerender } = render(<ReleaseConfirmationDialog {...props} />);

    rerender(<ReleaseConfirmationDialog {...props} error="发布策略已经变化" />);

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('发布策略已经变化');
    await waitFor(() => expect(document.activeElement).toBe(alert));
  });
});
