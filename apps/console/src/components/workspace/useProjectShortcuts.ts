import { useEffect, useState } from 'react';

const PIN_KEY = 'mofu.projects.pinned';
const RECENT_KEY = 'mofu.projects.recent';
function read(key: string): string[] {
  try { const value: unknown = JSON.parse(localStorage.getItem(key) || '[]'); return Array.isArray(value) ? [...new Set(value.filter((item): item is string => typeof item === 'string'))].slice(0, 20) : []; } catch { return []; }
}
function write(key: string, value: string[]) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* Shortcuts remain usable when storage is unavailable. */ } }

export function useProjectShortcuts(project: string | null) {
  const [pinned, setPinned] = useState(() => read(PIN_KEY));
  const [recent, setRecent] = useState(() => read(RECENT_KEY));
  useEffect(() => {
    if (!project) return;
    // Synchronize the persisted recent-project list when browser history changes project.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setRecent(current => { const next = [project, ...current.filter(item => item !== project)].slice(0, 12); write(RECENT_KEY, next); return next; });
  }, [project]);
  function togglePin(id: string) { setPinned(current => { const next = current.includes(id) ? current.filter(item => item !== id) : [...current, id]; write(PIN_KEY, next); return next; }); }
  return { pinned, recent, togglePin };
}
