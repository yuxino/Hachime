import { createContext, useContext } from 'react';

export const AnalyticsPageNames = createContext<Record<string, string>>({});
export function pageName(path: string, titles: Record<string, string> = {}) {
  if (path.includes('/:id')) return `${path.startsWith('/en/') ? '英文 · ' : ''}${/\/essays\/|\/blog\//.test(path) ? '多篇内容' : '多个页面'}（历史路径已合并）`;
  // Both public legacy URLs were checked against the rendered demo-blog article.
  // Keep their recorded paths separate; only resolve the display name.
  if (/^\/(?:en\/)?essays\/manga-ocr$/.test(path)) {
    const current = titles[path.replace('/manga-ocr', '/archive-manga-ocr')];
    if (current) return `${current} · 旧链接`;
  }
  return titles[path] || (path === '/' ? '首页' : path === '/en' ? '首页 · 英文' : path);
}
export function usePageName() {
  const titles = useContext(AnalyticsPageNames);
  return (path: string) => pageName(path, titles);
}
