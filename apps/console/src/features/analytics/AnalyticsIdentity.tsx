import { useState } from 'react';
import { Bot, Command, Globe, HelpCircle, Languages, MapPin, Monitor, Network, Smartphone, Tablet, Terminal } from 'lucide-react';
import type { AnalyticsDimension } from '../../types';
import { dimensionValue } from './analytics-model';
import flagAssets from './data/country-flags.json';

const isoCountries = new Set(flagAssets.isoCodes);
const extraCountries: Readonly<Record<string, string>> = flagAssets.extraCodes;

export function CountryFlag({ country }: { country: string }) {
  const [failedSource, setFailedSource] = useState<string | null>(null);
  const code = country.toUpperCase();
  const label = dimensionValue('country', /^[a-z]{2}$/i.test(country) ? code : country);
  const filename = isoCountries.has(code) ? code.toLowerCase() : Object.hasOwn(extraCountries, code) ? extraCountries[code] : undefined;
  // Production base contains this release's immutable CDN path. Root-relative local
  // paths keep history-route navigation from resolving flags below the current page.
  const configuredBase = import.meta.env.BASE_URL;
  const base = configuredBase && configuredBase !== './' ? configuredBase : '/';
  const source = filename ? `${base.endsWith('/') ? base : `${base}/`}flags/flag-icons-${flagAssets.version}/4x3/${filename}.svg` : null;
  if (!source || failedSource === source) {
    return <Globe role="img" aria-label={source ? `${label}旗帜暂不可用` : label} className="h-4 w-4 shrink-0 text-ink/45" />;
  }
  return <img src={source} alt={`${label}旗帜`} width="24" height="16" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setFailedSource(source)} className="h-4 w-6 shrink-0 rounded-[1px] object-contain" />;
}

export function AnalyticsIdentity({ dimension, value }: { dimension: AnalyticsDimension; value: string }) {
  const iconClass = 'h-4 w-4';
  let icon: React.ReactNode = null;
  if (dimension === 'country') icon = <CountryFlag country={value} />;
  else if (dimension === 'region' || dimension === 'city') icon = <MapPin className={iconClass} />;
  else if (dimension === 'operator') icon = <Network className={iconClass} />;
  else if (dimension === 'language') icon = <Languages className={iconClass} />;
  else if (value === 'unknown' || value === 'other') {
    if (['device', 'browser', 'os'].includes(dimension)) icon = <HelpCircle className={iconClass} />;
  } else if (value === 'bot') icon = <Bot className={iconClass} />;
  else if (dimension === 'device') {
    const Icon = value === 'mobile' ? Smartphone : value === 'tablet' ? Tablet : Monitor;
    icon = <Icon className={iconClass} />;
  } else if (dimension === 'browser') icon = <BrowserMark browser={value} />;
  else if (dimension === 'os') {
    if (value === 'windows') icon = <svg viewBox="0 0 20 20" className={iconClass} fill="currentColor"><path d="M2 3.8 8.8 3v6.1H2zm8-1L18 2v7.1h-8zM2 10.5h6.8v6.4L2 16.1zm8 0h8V18l-8-.9z" /></svg>;
    else if (value === 'macos' || value === 'ios') icon = <Command className={iconClass} />;
    else if (value === 'android') icon = <Bot className={iconClass} />;
    else if (value === 'linux') icon = <Terminal className={iconClass} />;
    else icon = <Globe className={iconClass} />;
  }
  if (!icon) return null;
  return <span className="relative flex h-5 w-5 shrink-0 items-center justify-center text-ink/65" aria-hidden={dimension !== 'country' ? true : undefined}>{icon}</span>;
}

function BrowserMark({ browser }: { browser: string }) {
  const common = { viewBox: '0 0 20 20', className: 'h-4 w-4', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5 };
  if (browser === 'safari') return <svg {...common}><circle cx="10" cy="10" r="8" /><path d="m13.8 6.2-2.4 5.2-5.2 2.4 2.4-5.2z" fill="currentColor" /><path d="M10 2v2m0 12v2M2 10h2m12 0h2" /></svg>;
  if (browser === 'chrome') return <svg {...common}><circle cx="10" cy="10" r="8" /><circle cx="10" cy="10" r="3" /><path d="M10 7h7.4M7.4 11.5 3.7 5M11.5 12.6 7.8 18" /></svg>;
  if (browser === 'edge') return <svg {...common}><path d="M3 11c-1-5 3-9 7-9 5 0 8 4 8 8-3-4-7-3-7-1 0 2 4 2 6 2-1 5-4 7-8 7-3 0-6-2-6-5 0-2 2-4 5-4-2 2-2 4 0 5 2 1 5 0 5-1" /></svg>;
  if (browser === 'firefox') return <svg {...common}><path d="m6 3-1 4-3 1c0 7 3 10 8 10 6 0 9-6 7-10l-3-5 1 5-4-2 1 3c3 2 2 6-2 6-3 0-5-3-3-5L5 8z" /></svg>;
  if (browser === 'opera') return <svg {...common}><ellipse cx="10" cy="10" rx="6.5" ry="8" strokeWidth="2.7" /><path d="M12 3c-5 2-5 12 0 14" /></svg>;
  if (browser === 'samsung') return <svg {...common}><circle cx="10" cy="10" r="5.5" /><ellipse cx="10" cy="10" rx="9" ry="3" transform="rotate(-25 10 10)" /></svg>;
  return <Globe className="h-4 w-4" />;
}
