import { useSyncExternalStore } from 'react';

export type ConsoleLocale = 'zh-CN' | 'en';
export const preferenceKey = 'hachime:locale';
const catalogs = import.meta.glob<Record<string, string>>('./*.json', { import: 'default', eager: true });
const english = Object.assign(Object.create(null) as Record<string, string>, ...Object.values(catalogs));
const listeners = new Set<() => void>();

function savedLocale(): ConsoleLocale {
  try { return localStorage.getItem(preferenceKey) === 'en' ? 'en' : 'zh-CN'; }
  catch { return 'zh-CN'; }
}
let current = savedLocale();
export const locale = () => current;
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function useLocale() {
  return useSyncExternalStore(subscribe, locale, () => 'zh-CN' as const);
}
export function setLocale(next: ConsoleLocale) {
  try { localStorage.setItem(preferenceKey, next); } catch { /* The current tab still switches. */ }
  current = next;
  if (typeof document !== 'undefined') document.documentElement.lang = next;
  listeners.forEach(listener => listener());
}

export function message(source: string, ...parameters: unknown[]): string {
  const format = current === 'en' ? english[source] || source : source;
  // One pass only. A supplied project name such as "$& {0}" is always data.
  return parameters.length ? format.replace(/\{(\d+)\}/g, (_: string, n: string) => String(parameters[Number(n)])) : format;
}

// Form errors can outlive a language switch. Match only whole known UI errors.
export function formError(value: string | null) {
  if (!value) return value;
  if (current === 'en') return message(value);
  return Object.keys(english).find(key => english[key] === value) ?? value;
}

export function numberFormatter(options?: Intl.NumberFormatOptions) {
  const formats = { 'zh-CN': new Intl.NumberFormat('zh-CN', options), en: new Intl.NumberFormat('en', options) };
  return { format: (value: number) => formats[current].format(value) };
}
