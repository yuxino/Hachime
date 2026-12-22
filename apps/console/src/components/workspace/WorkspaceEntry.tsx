import { Component, lazy, Suspense, type ReactNode } from 'react';
import { Loader2, RefreshCw } from 'lucide-react';
import type { AdminAccess } from '../AdminUnlock';

const WorkspaceRouter = lazy(() => import('./WorkspaceRouter').then((module) => ({
  default: module.WorkspaceRouter,
})));

class WorkspaceLoadBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (this.state.failed) {
      return (
        <main className="mofu-shell flex min-h-svh items-center justify-center px-6 text-ink">
          <div role="alert" className="w-full max-w-md">
            <h1 className="text-2xl font-semibold">工作区暂时无法打开</h1>
            <p className="mt-3 text-sm leading-6 text-ink/60">请检查网络后重新加载，当前地址会保留。</p>
            <button type="button" onClick={() => window.location.reload()} className="mofu-btn-primary mt-6 min-h-11 px-4">
              <RefreshCw className="h-4 w-4" />重新加载
            </button>
          </div>
        </main>
      );
    }
    return this.props.children;
  }
}

export default function WorkspaceEntry(access: AdminAccess) {
  return (
    <WorkspaceLoadBoundary>
      <Suspense fallback={
        <main className="mofu-shell flex min-h-svh items-center justify-center px-6 text-ink">
          <div role="status" className="flex items-center gap-3 text-sm text-ink/55">
            <Loader2 className="h-4 w-4 animate-spin" />正在打开工作区…
          </div>
        </main>
      }>
        <WorkspaceRouter {...access} />
      </Suspense>
    </WorkspaceLoadBoundary>
  );
}
