import { normalizeAnalyticsClientIp } from './client-ip';
import { boundedLocationName, normalizeAnalyticsSubdivision } from './geography-name';

export type GeoProvider = 'ipinfo' | 'ipwhois';
export type GeoProvenance = { geoSource: GeoProvider | 'unknown'; geoQueriedAt: string | null };
export type AnalyticsGeoStatus = { configured: boolean; available: boolean; provider: GeoProvider | null };
export type AnalyticsGeoDetails = AnalyticsGeoStatus & { queriedAt: string | null; cacheHit: boolean };
export type IpLocation = GeoProvenance & { country: string; region: string; city: string; operator: string };
export type IpLocationOptions = {
  provider: () => GeoProvider | null | undefined;
  token?: () => string | null | undefined;
  dailyLimit?: () => number;
  fetch?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
  cacheTtlMs?: number;
  maxCacheEntries?: number;
};
const UNKNOWN: IpLocation = { country: 'ZZ', region: 'unknown', city: 'unknown', operator: 'unknown', geoSource: 'unknown', geoQueriedAt: null };
const DAY = 86400000;
const countries = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'code' });
const knownCountry = (code: unknown): code is string => typeof code === 'string' && /^[A-Z]{2}$/.test(code) && !['ZZ', 'EU', 'EZ', 'QO', 'UN'].includes(code) && countries.of(code) !== code;
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

/** Parse only the selected provider's documented schema; unrelated metadata is never retained. */
export function parseIpLocation(body: unknown, ip: string, provider: GeoProvider, queriedAt: string): IpLocation {
  const data = object(body);
  if (typeof data.ip !== 'string' || normalizeAnalyticsClientIp(data.ip) !== ip) throw new Error('IP lookup response does not match request');
  if (provider === 'ipwhois' && data.success !== true) throw new Error('IP lookup was unsuccessful');
  const geo = provider === 'ipinfo' ? object(data.geo) : data;
  if (!knownCountry(geo.country_code)) throw new Error('IP lookup has no country');
  const country = geo.country_code;
  const region = normalizeAnalyticsSubdivision(country, {
    iso_code: typeof geo.region_code === 'string' ? geo.region_code.replace(new RegExp(`^${country}-`), '') : undefined,
    names: { en: typeof geo.region === 'string' ? geo.region : undefined },
  });
  const network = object(provider === 'ipinfo' ? data.as : data.connection);
  return {
    country, region, city: boundedLocationName(geo.city),
    operator: boundedLocationName(provider === 'ipinfo' ? network.name : network.isp || network.org),
    geoSource: provider, geoQueriedAt: queriedAt,
  };
}

/** HTTPS only, fixed hosts, bounded requests/cache, and fail-unknown. No source fallback. */
export function createIpLocationLookup(options: IpLocationOptions) {
  const now = options.now ?? Date.now, fetcher = options.fetch ?? fetch;
  const ttl = options.cacheTtlMs ?? 6 * 3600000, maxEntries = options.maxCacheEntries ?? 4096;
  const cache = new Map<string, { network: IpLocation; expiresAt: number }>();
  const pending = new Map<string, Promise<IpLocation>>();
  let selected: GeoProvider | null = null, selectedToken = '', generation = 0;
  let lastSuccess = 0, blockedUntil = 0, requests = 0, windowStart = now();
  function configuration() {
    const provider = options.provider() || null, token = provider === 'ipinfo' ? options.token?.() || '' : '';
    if (provider !== selected || token !== selectedToken) {
      selected = provider; selectedToken = token; generation++;
      cache.clear(); pending.clear(); lastSuccess = 0; blockedUntil = 0;
    }
    return { provider, token, configured: Boolean(provider && (provider !== 'ipinfo' || token)) };
  }
  const status = async (): Promise<AnalyticsGeoStatus> => {
    const config = configuration();
    return { configured: config.configured, provider: config.provider, available: config.configured && lastSuccess > 0 && now() - lastSuccess < DAY && now() >= blockedUntil };
  };
  function remember(ip: string, network: IpLocation, duration: number) {
    cache.delete(ip);
    cache.set(ip, { network, expiresAt: now() + duration });
    while (cache.size > maxEntries) cache.delete(cache.keys().next().value!);
  }
  async function lookup(rawIp: string | null): Promise<{ network: IpLocation; geolocation: AnalyticsGeoDetails }> {
    const config = configuration(), ip = normalizeAnalyticsClientIp(rawIp ?? undefined);
    const details = (network: IpLocation, cacheHit: boolean): AnalyticsGeoDetails => ({ configured: config.configured, provider: config.provider, available: network.geoSource !== 'unknown', queriedAt: network.geoQueriedAt, cacheHit });
    if (!config.configured || !config.provider || !ip) return { network: { ...UNKNOWN }, geolocation: details(UNKNOWN, false) };
    const cached = cache.get(ip);
    if (cached && cached.expiresAt > now()) {
      cache.delete(ip); cache.set(ip, cached);
      return { network: { ...cached.network }, geolocation: details(cached.network, true) };
    }
    cache.delete(ip);
    if (now() - windowStart >= DAY) { windowStart = now(); requests = 0; }
    let work = pending.get(ip);
    if (!work) {
      if (now() < blockedUntil || pending.size >= 4 || requests >= (options.dailyLimit?.() ?? 800)) return { network: { ...UNKNOWN }, geolocation: details(UNKNOWN, false) };
      const provider = config.provider, startedGeneration = generation;
      requests++;
      work = (async () => {
        const controller = new AbortController();
        let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
        const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 1800);
        try {
          const url = provider === 'ipinfo' ? `https://api.ipinfo.io/lookup/${encodeURIComponent(ip)}`
            : `https://ipwho.is/${encodeURIComponent(ip)}?fields=ip,success,country_code,region,region_code,city,connection&lang=zh-CN`;
          const response = await fetcher(url, { redirect: 'error', signal: controller.signal, headers: { Accept: 'application/json', ...(provider === 'ipinfo' ? { Authorization: `Bearer ${config.token}` } : {}) } });
          if (!response.ok) {
            if (startedGeneration === generation) {
              const retry = Number(response.headers.get('retry-after'));
              blockedUntil = now() + (response.status === 429 ? Number.isFinite(retry) && retry > 0 ? Math.min(retry * 1000, DAY) : DAY : [401, 403].includes(response.status) ? 3600000 : 30000);
            }
            await response.body?.cancel();
            throw new Error('IP lookup unavailable');
          }
          // Bound even chunked responses; a body without Content-Length is not trusted.
          reader = response.body?.getReader();
          if (!reader || Number(response.headers.get('content-length')) > 16384) throw new Error('Invalid IP lookup response');
          const chunks: Uint8Array[] = []; let size = 0;
          while (true) {
            const part = await reader.read();
            if (part.done) break;
            size += part.value.byteLength;
            if (size > 16384) { await reader.cancel(); throw new Error('IP lookup response too large'); }
            chunks.push(part.value);
          }
          const result = parseIpLocation(JSON.parse(Buffer.concat(chunks).toString('utf8')), ip, provider, new Date(now()).toISOString());
          if (startedGeneration !== generation) return { ...UNKNOWN };
          lastSuccess = now(); remember(ip, result, ttl);
          return result;
        } catch {
          // Never log a token, URL, raw response or transport exception. Expired data is not reused.
          if (startedGeneration === generation) { lastSuccess = 0; remember(ip, { ...UNKNOWN }, 30000); }
          return { ...UNKNOWN };
        } finally {
          controller.abort();
          try { await reader?.cancel(); } catch { /* Already closed or aborted. */ }
          reader?.releaseLock();
          clearTimeout(timeout);
        }
      })();
      pending.set(ip, work);
      void work.finally(() => { if (pending.get(ip) === work) pending.delete(ip); });
    }
    const network = await work;
    return { network: { ...network }, geolocation: details(network, false) };
  }
  return { lookup, status };
}
