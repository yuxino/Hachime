// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { PublishDialog } from './PublishDialog';

afterEach(cleanup);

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
