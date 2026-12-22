import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import AdminUnlock from './AdminUnlock';

describe('AdminUnlock', () => {
  it('does not mount control-plane children before the server mode is known', () => {
    const Child = vi.fn(() => <div>management queries</div>);
    const queryClient = new QueryClient();

    const markup = renderToString(
      <QueryClientProvider client={queryClient}>
        <AdminUnlock>
          <Child />
        </AdminUnlock>
      </QueryClientProvider>,
    );

    expect(markup).toContain('正在连接 Hachime 控制台');
    expect(markup).not.toContain('解锁 Hachime 控制台');
    expect(markup).not.toContain('management queries');
    expect(Child).not.toHaveBeenCalled();
  });
});
