import { useState } from 'react';

export function AnalyticsProjectIcon({ value, project }: { value?: string | null; project: string }) {
  const [failed, setFailed] = useState<string | null>(null);
  let source: string | null = null;
  try {
    if (value && (/^https?:\/\//.test(value) || (value.startsWith('/') && !value.startsWith('//')))) {
      const url = new URL(value, window.location.origin);
      if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) source = url.href;
    }
  } catch {
    // Invalid project icons fall back to initials.
  }
  return <span aria-hidden="true" className="flex h-7 w-7 shrink-0 items-center justify-center overflow-hidden rounded-md border border-edge/10 bg-panel font-mono text-[10px] uppercase text-ink/45">
    {source && failed !== source
      ? <img src={source} alt="" width="28" height="28" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(source)} className="h-full w-full object-contain" />
      : project.slice(0, 2)}
  </span>;
}
