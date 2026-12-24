import { createHash } from 'node:crypto';
import { isIP } from 'node:net';

export type AnalyticsUtm = {
  source?: string;
  medium?: string;
  campaign?: string;
  content?: string;
  term?: string;
};

export type AnalyticsAppContainer =
  | 'wechat'
  | 'xiaohongshu'
  | 'weibo'
  | 'douyin'
  | 'qq'
  | 'feishu'
  | 'dingtalk'
  | 'zhihu'
  | 'bilibili'
  | 'telegram'
  | 'x'
  | 'slack'
  | 'discord'
  | 'none';

export function classifyAnalyticsAppContainer(userAgent: string): AnalyticsAppContainer {
  const ua = userAgent.slice(0, 1024);
  if (/MicroMessenger\//i.test(ua)) return 'wechat';
  if (/\bxhs(?:app)?\b|discover\/\d|Xiaohongshu/i.test(ua)) return 'xiaohongshu';
  if (/Weibo/i.test(ua)) return 'weibo';
  if (/BytedanceWebview|Aweme|NewsArticle|ByteLocale/i.test(ua)) return 'douyin';
  if (/\bQQ\/\d|MQQBrowser/i.test(ua)) return 'qq';
  if (/Lark|Feishu/i.test(ua)) return 'feishu';
  if (/DingTalk/i.test(ua)) return 'dingtalk';
  if (/ZhihuHybrid|osee2unifiedRelease/i.test(ua)) return 'zhihu';
  if (/BiliApp/i.test(ua)) return 'bilibili';
  if (/Telegram/i.test(ua)) return 'telegram';
  if (/TwitterAndroid|Twitter for iPhone/i.test(ua)) return 'x';
  if (/Slack(?:_CFNetwork|\/)/i.test(ua)) return 'slack';
  if (/Discord/i.test(ua)) return 'discord';
  return 'none';
}

export type AnalyticsRolloutVariant = 'stable' | 'candidate' | 'preview' | '';
export type AnalyticsViewportBucket = 'xs' | 'sm' | 'md' | 'lg' | 'unknown';
export type AnalyticsColorScheme = 'light' | 'dark' | 'unknown';
export type AnalyticsEventPropValue = string | number | boolean;
export type AnalyticsEventProps = Record<string, AnalyticsEventPropValue>;

export type AnalyticsEngagement = {
  activeDurationMs: number;
  maxScrollDepth: number;
  bounced?: boolean;
};

export type AnalyticsVitals = {
  ttfb?: number;
  fcp?: number;
  lcp?: number;
  cls?: number;
  inp?: number;
};

export type AnalyticsErrorPayload = {
  name: string;
  message: string;
  source?: string;
  line?: number;
  col?: number;
  firstInSession?: boolean;
};

export type ProjectAnalyticsConfig = {
  enabled: boolean;
  collectVitals: boolean;
  collectErrors: boolean;
  collectEngagement: boolean;
  collectAutoEvents: boolean;
};

export const DEFAULT_PROJECT_ANALYTICS_CONFIG: ProjectAnalyticsConfig = {
  enabled: true,
  collectVitals: true,
  collectErrors: true,
  collectEngagement: true,
  collectAutoEvents: true,
};

export function normalizeProjectAnalyticsConfig(
  input?: Partial<ProjectAnalyticsConfig> | null,
): ProjectAnalyticsConfig {
  return {
    enabled: typeof input?.enabled === 'boolean' ? input.enabled : DEFAULT_PROJECT_ANALYTICS_CONFIG.enabled,
    collectVitals: typeof input?.collectVitals === 'boolean' ? input.collectVitals : DEFAULT_PROJECT_ANALYTICS_CONFIG.collectVitals,
    collectErrors: typeof input?.collectErrors === 'boolean' ? input.collectErrors : DEFAULT_PROJECT_ANALYTICS_CONFIG.collectErrors,
    collectEngagement: typeof input?.collectEngagement === 'boolean' ? input.collectEngagement : DEFAULT_PROJECT_ANALYTICS_CONFIG.collectEngagement,
    collectAutoEvents: typeof input?.collectAutoEvents === 'boolean' ? input.collectAutoEvents : DEFAULT_PROJECT_ANALYTICS_CONFIG.collectAutoEvents,
  };
}

/**
 * Shared with the injected tracker (self-contained, no external imports).
 * Accepts normalized UTM/promo labels under the practical balanced privacy policy:
 * known channels normalize to canonical hostnames while custom campaign/source slugs stay readable.
 */
export function normalizeAnalyticsUtm(input: unknown): AnalyticsUtm | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const raw = input as Record<string, unknown>;
  const allowed = ['source', 'medium', 'campaign', 'content', 'term'];
  if (Object.keys(raw).some((key) => !allowed.includes(key))) return null;
  const aliases: Record<string, string> = {
    chatgpt: 'chatgpt.com', 'chat.openai.com': 'chatgpt.com', 'chatgpt.com': 'chatgpt.com',
    claude: 'claude.ai', 'claude.ai': 'claude.ai',
    perplexity: 'perplexity.ai', 'perplexity.ai': 'perplexity.ai',
    gemini: 'gemini.google.com', 'gemini.google.com': 'gemini.google.com',
    deepseek: 'chat.deepseek.com', 'deepseek.com': 'chat.deepseek.com', 'chat.deepseek.com': 'chat.deepseek.com',
    doubao: 'doubao.com', 'doubao.com': 'doubao.com',
    google: 'google.com', 'google.com': 'google.com',
    bing: 'bing.com', 'bing.com': 'bing.com',
    baidu: 'baidu.com', 'baidu.com': 'baidu.com',
    duckduckgo: 'duckduckgo.com', 'duckduckgo.com': 'duckduckgo.com',
    github: 'github.com', 'github.com': 'github.com',
    hackernews: 'news.ycombinator.com', hacker_news: 'news.ycombinator.com', hn: 'news.ycombinator.com', 'news.ycombinator.com': 'news.ycombinator.com',
    producthunt: 'producthunt.com', 'producthunt.com': 'producthunt.com',
    xinquji: 'xinquji.com', 'xinquji.com': 'xinquji.com',
    v2ex: 'v2ex.com', 'v2ex.com': 'v2ex.com',
    juejin: 'juejin.cn', 'juejin.cn': 'juejin.cn',
    sspai: 'sspai.com', 'sspai.com': 'sspai.com',
    x: 'x.com', twitter: 'x.com', 'twitter.com': 'x.com', 't.co': 'x.com', 'x.com': 'x.com',
    reddit: 'reddit.com', 'reddit.com': 'reddit.com',
    zhihu: 'zhihu.com', 'zhihu.com': 'zhihu.com',
    weibo: 'weibo.com', 'weibo.cn': 'weibo.com', 'weibo.com': 'weibo.com',
    bilibili: 'bilibili.com', 'b23.tv': 'bilibili.com', 'bilibili.com': 'bilibili.com',
    xiaohongshu: 'xiaohongshu.com', xhs: 'xiaohongshu.com', 'xhslink.com': 'xiaohongshu.com', 'xiaohongshu.com': 'xiaohongshu.com',
    youtube: 'youtube.com', 'youtu.be': 'youtube.com', 'youtube.com': 'youtube.com',
    telegram: 'telegram.org', 't.me': 'telegram.org', 'telegram.org': 'telegram.org',
    wechat: 'weixin.qq.com', weixin: 'weixin.qq.com', 'weixin.qq.com': 'weixin.qq.com', 'mp.weixin.qq.com': 'mp.weixin.qq.com',
    feishu: 'feishu.cn', lark: 'feishu.cn', 'feishu.cn': 'feishu.cn',
  };
  function cleanToken(value: unknown, limit: number, applyAlias: boolean): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim().toLowerCase();
    if (!trimmed || trimmed.length > limit) return null;
    if (/[\u0000-\u001f\u007f]|:\/\/|@|[?#\\<>"'`]/.test(trimmed)) return null;
    // Reject obvious high-entropy opaque secrets/tokens (>= 28 contiguous hex/base64 chars).
    if (/^[a-f0-9]{28,}$/i.test(trimmed) || /^[a-z0-9_-]{40,}$/i.test(trimmed)) return null;
    const normalized = trimmed.replace(/\s+/g, '-');
    if (!/^[\p{L}\p{N}][\p{L}\p{N}._:/-]{0,99}$/u.test(normalized)) return null;
    return applyAlias && Object.prototype.hasOwnProperty.call(aliases, normalized) ? aliases[normalized] : normalized;
  }
  const result: AnalyticsUtm = {};
  const source = cleanToken(raw.source, 64, true);
  const medium = cleanToken(raw.medium, 64, false);
  const campaign = cleanToken(raw.campaign, 100, false);
  const content = cleanToken(raw.content, 100, false);
  const term = cleanToken(raw.term, 100, false);
  if (source) result.source = source;
  if (medium) result.medium = medium;
  if (campaign) result.campaign = campaign;
  if (content) result.content = content;
  if (term) result.term = term;
  return Object.keys(result).length > 0 ? result : null;
}

/**
 * Shared with the injected tracker (self-contained, no node imports):
 * retains a sanitized external HTTP(S) referrer URL (`origin + pathname`) without query, hash,
 * credentials, ports, localhost, literal IPs, or sensitive path segments.
 */
export function normalizeAnalyticsReferrerUrl(input: unknown, currentHost: string): string | null {
  if (typeof input !== 'string' || !input || input.length > 2048) return null;
  try {
    const url = new URL(input);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    const host = url.hostname.toLowerCase().replace(/\.$/, '');
    const current = currentHost.toLowerCase().replace(/\.$/, '');
    if (!host || host === current) return null;
    if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(host) || /^[0-9.]+$/.test(host)) return null;
    if (/(?:^|\.)(?:localhost|local|internal|lan|home|invalid)$/.test(host)) return null;
    let redactNext = false;
    const safeSegments = url.pathname.split('/').filter(Boolean).slice(0, 10).map((segment) => {
      let decoded = segment;
      try { decoded = decodeURIComponent(segment); } catch { return ':id'; }
      const sensitive = redactNext;
      redactNext = /^(users?|accounts?|profiles?|emails?|tokens?|invite|reset|verify|auth|oauth|session|secret)$/i.test(decoded);
      if (sensitive || /@/.test(decoded) || decoded.length > 96 || /[a-f0-9]{32,}/i.test(decoded)) return ':id';
      return encodeURIComponent(decoded);
    });
    const path = safeSegments.length > 0 ? `/${safeSegments.join('/')}` : '/';
    const normalized = `${url.protocol}//${host}${path}`;
    return normalized.length <= 512 ? normalized : normalized.slice(0, 512);
  } catch {
    return null;
  }
}

export function normalizeServerReferrerUrl(input: unknown, currentHost: string): string | null {
  const value = normalizeAnalyticsReferrerUrl(input, currentHost);
  if (!value) return null;
  try {
    const host = new URL(value).hostname;
    const address = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
    if (isIP(address)) return null;
    return value;
  } catch {
    return null;
  }
}

export function normalizeAnalyticsReleaseVersion(input: unknown): number | null {
  if (typeof input !== 'number' && !(typeof input === 'string' && /^[1-9]\d{0,6}$/.test(input))) return null;
  const num = Number(input);
  return Number.isSafeInteger(num) && num >= 1 && num <= 1_000_000 ? num : null;
}

export function normalizeAnalyticsRolloutVariant(input: unknown): AnalyticsRolloutVariant {
  if (input === 'stable' || input === 'candidate' || input === 'preview') return input;
  return '';
}

export function normalizeAnalyticsViewportBucket(input: unknown): AnalyticsViewportBucket {
  if (input === 'xs' || input === 'sm' || input === 'md' || input === 'lg') return input;
  return 'unknown';
}

export function normalizeAnalyticsColorScheme(input: unknown): AnalyticsColorScheme {
  if (input === 'light' || input === 'dark') return input;
  return 'unknown';
}

/**
 * Shared with the injected tracker: bounded scalar custom event properties.
 * Never accepts nested objects, sensitive keys, or oversized values.
 */
export function normalizeAnalyticsEventProps(input: unknown): AnalyticsEventProps | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const entries = Object.entries(input as Record<string, unknown>);
  if (entries.length === 0 || entries.length > 8) return null;
  const sensitiveKey = /(?:password|passwd|pwd|token|secret|cookie|auth|email|phone|mobile|ssn|card|credit|cvv)/i;
  const output: AnalyticsEventProps = {};
  for (const [rawKey, rawVal] of entries) {
    const key = rawKey.trim().toLowerCase();
    if (!/^[a-z][a-z0-9_]{0,31}$/.test(key) || sensitiveKey.test(key)) return null;
    if (typeof rawVal === 'boolean') {
      output[key] = rawVal;
    } else if (typeof rawVal === 'number') {
      if (!Number.isFinite(rawVal)) return null;
      output[key] = Math.round(rawVal * 1000) / 1000;
    } else if (typeof rawVal === 'string') {
      const value = rawVal.trim();
      if (!value || value.length > 120 || /[\u0000-\u001f\u007f]/.test(value)) return null;
      output[key] = value;
    } else {
      return null;
    }
  }
  return Object.keys(output).length > 0 ? output : null;
}

export function normalizeAnalyticsEngagement(input: unknown): AnalyticsEngagement | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const raw = input as Record<string, unknown>;
  const allowed = ['activeDurationMs', 'maxScrollDepth', 'bounced'];
  if (Object.keys(raw).some((key) => !allowed.includes(key))) return null;
  const duration = Number(raw.activeDurationMs);
  const scroll = Number(raw.maxScrollDepth);
  if (!Number.isFinite(duration) || duration < 0 || duration > 1_800_000) return null;
  if (!Number.isFinite(scroll) || scroll < 0 || scroll > 100) return null;
  const result: AnalyticsEngagement = {
    activeDurationMs: Math.round(duration),
    maxScrollDepth: Math.round(scroll),
  };
  if (typeof raw.bounced === 'boolean') result.bounced = raw.bounced;
  return result;
}

export function normalizeAnalyticsVitals(input: unknown): AnalyticsVitals | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const raw = input as Record<string, unknown>;
  const allowed = ['ttfb', 'fcp', 'lcp', 'cls', 'inp'];
  if (Object.keys(raw).some((key) => !allowed.includes(key))) return null;
  const output: AnalyticsVitals = {};
  for (const key of ['ttfb', 'fcp', 'lcp', 'inp'] as const) {
    if (raw[key] !== undefined) {
      const value = Number(raw[key]);
      if (!Number.isFinite(value) || value < 0 || value > 60_000) return null;
      output[key] = Math.round(value);
    }
  }
  if (raw.cls !== undefined) {
    const value = Number(raw.cls);
    if (!Number.isFinite(value) || value < 0 || value > 10) return null;
    output.cls = Math.round(value * 10000) / 10000;
  }
  return Object.keys(output).length > 0 ? output : null;
}

function sanitizeErrorMessage(raw: string): string {
  return raw
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\bhttps?:\/\/[^\s"'<>]+/gi, (match) => {
      try {
        const parsed = new URL(match);
        return `${parsed.protocol}//${parsed.hostname}${parsed.pathname}`;
      } catch {
        return '[url]';
      }
    })
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[email]')
    .replace(/\b(?:Bearer\s+)?[A-Za-z0-9_-]{32,}\b/g, '[redacted]')
    .trim()
    .slice(0, 240);
}

function sanitizeErrorSource(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  const trimmed = raw.trim();
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return `${parsed.pathname}`.slice(0, 256);
    }
  } catch {
    if (trimmed.startsWith('/')) {
      return trimmed.split(/[?#]/, 1)[0].slice(0, 256);
    }
  }
  return undefined;
}

export function normalizeAnalyticsError(input: unknown): (AnalyticsErrorPayload & { fingerprint: string }) | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const raw = input as Record<string, unknown>;
  const allowed = ['name', 'message', 'source', 'line', 'col', 'firstInSession'];
  if (Object.keys(raw).some((key) => !allowed.includes(key))) return null;
  if (typeof raw.name !== 'string' || typeof raw.message !== 'string') return null;
  const name = raw.name.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 64) || 'Error';
  const message = sanitizeErrorMessage(raw.message);
  if (!message) return null;
  const source = sanitizeErrorSource(raw.source);
  const line = raw.line === undefined ? undefined : Number(raw.line);
  const col = raw.col === undefined ? undefined : Number(raw.col);
  if (line !== undefined && (!Number.isSafeInteger(line) || line < 0 || line > 1_000_000)) return null;
  if (col !== undefined && (!Number.isSafeInteger(col) || col < 0 || col > 1_000_000)) return null;
  const normalizedMsgForHash = message.replace(/\b\d+\b/g, ':n');
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([name, normalizedMsgForHash, source ?? '', line ?? 0]))
    .digest('hex');
  return {
    name,
    message,
    ...(source ? { source } : {}),
    ...(line !== undefined ? { line } : {}),
    ...(col !== undefined ? { col } : {}),
    ...(typeof raw.firstInSession === 'boolean' ? { firstInSession: raw.firstInSession } : {}),
    fingerprint,
  };
}

/** Standard Web Vitals thresholds (Good / Needs Improvement / Poor). */
export const VITALS_THRESHOLDS = {
  ttfb: { good: 800, poor: 1800 },
  fcp: { good: 1800, poor: 3000 },
  lcp: { good: 2500, poor: 4000 },
  cls: { good: 0.1, poor: 0.25 },
  inp: { good: 200, poor: 500 },
} as const;
