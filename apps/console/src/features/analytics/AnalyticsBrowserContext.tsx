import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ApiError, getAnalyticsBrowserContext, type AnalyticsBrowserContext as BrowserEvidence } from '../../utils/api';
import { browserCollectionPaused, browserVisitorId, PAUSE_COOKIE, sharedBrowserId, sharedCookieScope } from './browser-context';

type BrowserState = {
  identity: string | null; paused: boolean; domain: string | null; data?: BrowserEvidence;
  isPending: boolean; isFetching: boolean; denied: boolean; error: Error | null;
  checkedAt: number; canControl: boolean; message: string;
  refresh: () => void; togglePause: () => void;
};
const BrowserContext = createContext<BrowserState>({
  identity: null, paused: false, domain: null, isPending: false, isFetching: false,
  denied: false, error: null, checkedAt: 0, canControl: false, message: '',
  refresh: () => {}, togglePause: () => {},
});
// The hook and provider share this one context; standalone record readers have no claimed identity.
// eslint-disable-next-line react-refresh/only-export-components
export const useAnalyticsBrowser = () => useContext(BrowserContext);

export function AnalyticsBrowserProvider({ children }: { children: ReactNode }) {
  const query = useQuery({ queryKey: ['analytics-browser-context'], queryFn: ({ signal }) => getAnalyticsBrowserContext(signal), retry: false, staleTime: 0 });
  const denied = query.error instanceof ApiError && [401, 403].includes(query.error.status);
  const data = denied ? undefined : query.data;
  const domain = sharedCookieScope(location.hostname, data?.sharedDomain ?? null);
  const [match, setMatch] = useState<{ domain: string | null; identity: string | null; storageId: string | null }>({ domain: null, identity: null, storageId: null });
  const [paused, setPaused] = useState(() => browserCollectionPaused(document.cookie));
  const [message, setMessage] = useState('');
  useEffect(() => {
    let active = true, version = 0;
    async function readBrowser() {
      const current = ++version;
      const cookie = document.cookie;
      const storageId = sharedBrowserId(cookie);
      setMatch(previous => previous.domain === domain && previous.storageId === storageId ? previous : { domain, identity: null, storageId });
      setPaused(browserCollectionPaused(cookie));
      try {
        const identity = domain ? await browserVisitorId(cookie, domain) : null;
        if (active && current === version) setMatch({ domain, identity, storageId });
      } catch {
        if (active && current === version) setMessage('浏览器不支持标识核对。');
      }
    }
    const refresh = () => { if (active) void readBrowser(); };
    void Promise.resolve().then(refresh);
    window.addEventListener('focus', refresh);
    return () => { active = false; window.removeEventListener('focus', refresh); };
  }, [domain, query.dataUpdatedAt]);
  const canControl = Boolean(domain && data && !query.error && location.protocol === 'https:');
  function togglePause() {
    if (!canControl) return;
    const next = !browserCollectionPaused(document.cookie);
    document.cookie = `${PAUSE_COOKIE}=${next ? '1' : '0'}; Max-Age=7776000; Domain=${domain}; Path=/; SameSite=Lax; Secure`;
    const applied = browserCollectionPaused(document.cookie);
    setPaused(applied);
    setMessage(applied === next ? next
      ? '已暂停此共享域内本浏览器的新采集。历史数据保留；已发出的请求可能仍入库。'
      : '已恢复；重新加载要统计的站点后继续采集。隐私设置仍优先。'
      : '浏览器未接受设置，请检查 Cookie 权限或同名设置。');
  }
  return <BrowserContext.Provider value={{
    identity: data && domain && match.domain === domain ? match.identity : null,
    paused, domain, data, isPending: query.isPending, isFetching: query.isFetching,
    denied, error: query.error, checkedAt: query.dataUpdatedAt, canControl, message,
    refresh: () => { void query.refetch(); }, togglePause,
  }}>{children}</BrowserContext.Provider>;
}
