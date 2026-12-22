// @vitest-environment jsdom

import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SegmentedControl } from './SegmentedControl';

describe('monochrome UI primitives', () => {
  it('exposes the selected segment and emits changes', () => {
    const onChange = vi.fn();
    render(
      <SegmentedControl
        aria-label="筛选状态"
        items={[
          { value: 'all', label: '全部', count: 3 },
          { value: 'warning', label: '需处理', count: 1 },
        ]}
        onChange={onChange}
        value="all"
      />,
    );

    expect(screen.getByRole('button', { name: /全部\s*3/ }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: /需处理\s*1/ }));
    expect(onChange).toHaveBeenCalledWith('warning');
  });

});
