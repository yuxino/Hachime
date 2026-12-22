import { createContext, useContext } from 'react';
import { createBrowserRouter, RouterProvider } from 'react-router-dom';
import { RefreshCw } from 'lucide-react';
import App from '../../App';

const AdminAuthContext = createContext(true);
function RoutedApp() { return <App adminAuthRequired={useContext(AdminAuthContext)} />; }
function WorkspaceLoadError() {
  return <main className="flex min-h-svh items-center justify-center bg-canvas px-6 text-ink"><div role="alert" className="w-full max-w-md"><h1 className="text-2xl font-semibold">页面暂时无法打开</h1><p className="mt-3 text-sm leading-6 text-ink/60">页面资源可能尚未加载完成。请检查连接后重新加载；地址会保留。</p><button type="button" onClick={() => window.location.reload()} className="mofu-btn-primary mt-6 min-h-11 px-4"><RefreshCw className="h-4 w-4" />重新加载</button></div></main>;
}
const router = createBrowserRouter([{ path: '*', element: <RoutedApp />, errorElement: <WorkspaceLoadError /> }]);
if (import.meta.hot) import.meta.hot.dispose(() => router.dispose());

export function WorkspaceRouter({ authRequired }: { authRequired: boolean }) {
  return <AdminAuthContext value={authRequired}><RouterProvider router={router} /></AdminAuthContext>;
}
