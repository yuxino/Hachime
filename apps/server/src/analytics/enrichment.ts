import type { Request } from 'express';
import { getEnvironment } from '../config/env';
import { normalizeAnalyticsClientIp } from './client-ip';
import { createIpLocationLookup, type IpLocationOptions, type AnalyticsGeoDetails, type GeoProvenance } from './ip-location';
export { normalizeAnalyticsClientIp } from './client-ip';
export type { AnalyticsGeoDetails, AnalyticsGeoStatus } from './ip-location';

import { classifyAnalyticsAppContainer, type AnalyticsAppContainer } from './telemetry';
export { classifyAnalyticsAppContainer, type AnalyticsAppContainer };

export type AnalyticsEnrichment = GeoProvenance & {
  country: string; region: string; city: string; operator: string;
  device: string; browser: string; os: string; language: string;
  appContainer?: AnalyticsAppContainer;
};
type AnalyticsRequest = Pick<Request, 'ip' | 'headers'>;

function header(req: AnalyticsRequest, key: string, limit: number): string {
  const value = req.headers[key];
  return typeof value === 'string' ? value.slice(0, limit) : '';
}

export function classifyAnalyticsAgent(userAgent: string): Pick<AnalyticsEnrichment, 'device' | 'browser' | 'os'> {
  const ua = userAgent.slice(0, 1024);
  const bot = /bot\b|crawler|spider|headless|slurp|bingpreview|facebookexternalhit|\bGoogleOther(?:-Image|-Video)?\b|\bGoogle-InspectionTool\b|\bGoogle-Read-Aloud\b|\bGoogle-Extended\b|\bGoogle-Safety\b|\bMediapartners-Google\b|\bFeedFetcher-Google\b|\bAPIs-Google\b|\bChatGPT-User\b|\bClaude-User\b|\banthropic-ai\b|\bmeta-externalagent\b|\bmeta-externalfetcher\b|\bChrome-Lighthouse\b/i.test(ua);
  const os = /Android/i.test(ua) ? 'android'
    : /iPhone|iPad|iPod/i.test(ua) ? 'ios'
      : /CrOS/i.test(ua) ? 'chromeos'
        : /Windows/i.test(ua) ? 'windows'
          : /Macintosh|Mac OS X/i.test(ua) ? 'macos'
            : /Linux|X11/i.test(ua) ? 'linux' : 'unknown';
  const device = bot ? 'bot'
    : /iPad|Tablet|Silk\//i.test(ua) || (os === 'android' && !/Mobile/i.test(ua)) ? 'tablet'
      : /Mobile|iPhone|iPod/i.test(ua) ? 'mobile'
        : ['windows', 'macos', 'linux', 'chromeos'].includes(os) ? 'desktop' : 'unknown';
  const browser = bot ? 'bot'
    : /Edg(?:e|A|iOS)?\//i.test(ua) ? 'edge'
      : /OPR\/|Opera/i.test(ua) ? 'opera'
        : /SamsungBrowser\//i.test(ua) ? 'samsung'
          : /Firefox\/|FxiOS\//i.test(ua) ? 'firefox'
            : /Chrome\/|CriOS\//i.test(ua) ? 'chrome'
              : /Version\/.*Safari\//i.test(ua) ? 'safari' : 'unknown';
  return { device, browser, os };
}

export function primaryAnalyticsLanguage(acceptLanguage: string): string {
  const ranked = acceptLanguage.slice(0, 512).split(',').slice(0, 20).map((entry, index) => {
    const match = entry.trim().match(/^([A-Za-z]{2,8})(?:-[A-Za-z0-9]{1,8})*(?:\s*;\s*q=(0(?:\.\d{1,3})?|1(?:\.0{1,3})?))?$/);
    return match ? { value: match[1].toLowerCase(), quality: match[2] === undefined ? 1 : Number(match[2]), index } : null;
  }).filter((entry): entry is NonNullable<typeof entry> => Boolean(entry && entry.quality > 0));
  ranked.sort((a, b) => b.quality - a.quality || a.index - b.index);
  return ranked[0]?.value || 'unknown';
}

export function createAnalyticsEnricher(options: IpLocationOptions) {
  const location = createIpLocationLookup(options);
  async function browserContext(req: AnalyticsRequest): Promise<{ network: AnalyticsEnrichment; geolocation: AnalyticsGeoDetails }> {
    // req.ip is resolved by Express at the configured trusted-proxy boundary.
    const result = await location.lookup(normalizeAnalyticsClientIp(req.ip));
    const userAgent = header(req, 'user-agent', 1024);
    const appContainer = classifyAnalyticsAppContainer(userAgent);
    return {
      network: {
        ...result.network,
        ...classifyAnalyticsAgent(userAgent),
        language: primaryAnalyticsLanguage(header(req, 'accept-language', 512)),
        ...(appContainer !== 'none' ? { appContainer } : {}),
      },
      geolocation: result.geolocation,
    };
  }
  return {
    browserContext,
    async enrich(req: AnalyticsRequest): Promise<AnalyticsEnrichment> { return (await browserContext(req)).network; },
    status: location.status,
    asnStatus: location.status,
  };
}
const enricher = createAnalyticsEnricher({
  provider: () => getEnvironment().analyticsGeoProvider,
  token: () => getEnvironment().ipinfoToken,
  dailyLimit: () => getEnvironment().analyticsGeoDailyLimit,
});
export const getAnalyticsBrowserContext = enricher.browserContext;
export const enrichAnalyticsRequest = enricher.enrich;
export const getAnalyticsGeoStatus = enricher.status;
export const getAnalyticsAsnStatus = enricher.asnStatus;
