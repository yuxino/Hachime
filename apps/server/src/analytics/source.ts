export type AnalyticsLinkSource = { param: 'utm_source' | 'ref'; value: string };

/** Shared with the injected tracker. Only reviewed aliases are retained, never arbitrary query data. */
export function normalizeAnalyticsLinkSource(input: unknown): AnalyticsLinkSource | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const source = input as Record<string, unknown>;
  if (Object.keys(source).some(key => key !== 'param' && key !== 'value') || typeof source.value !== 'string' || source.value.length > 100) return null;
  const aliases: Record<string, string> = {
    'chatgpt.com': 'chatgpt.com', chatgpt: 'chatgpt.com', 'chat.openai.com': 'chatgpt.com',
    'opentoolshub.com': 'opentoolshub.com', 'theweekly.com': 'theweekly.com',
    'wo.com': 'wo.com', 'dshplugin.dev': 'dshplugin.dev',
    'xinquji.com': 'xinquji.com', xinquji: 'xinquji.com',
    'producthunt.com': 'producthunt.com', producthunt: 'producthunt.com',
    'github.com': 'github.com', github: 'github.com',
    'google.com': 'google.com', google: 'google.com', 'bing.com': 'bing.com', bing: 'bing.com',
    'claude.ai': 'claude.ai', claude: 'claude.ai', 'perplexity.ai': 'perplexity.ai', perplexity: 'perplexity.ai', 'doubao.com': 'doubao.com', doubao: 'doubao.com',
    'gemini.google.com': 'gemini.google.com', gemini: 'gemini.google.com',
    'chat.deepseek.com': 'chat.deepseek.com', 'deepseek.com': 'chat.deepseek.com', deepseek: 'chat.deepseek.com',
    'news.ycombinator.com': 'news.ycombinator.com', hn: 'news.ycombinator.com', hackernews: 'news.ycombinator.com', hacker_news: 'news.ycombinator.com',
    'v2ex.com': 'v2ex.com', v2ex: 'v2ex.com', 'juejin.cn': 'juejin.cn', juejin: 'juejin.cn', 'sspai.com': 'sspai.com', sspai: 'sspai.com',
    'baidu.com': 'baidu.com', baidu: 'baidu.com', 'duckduckgo.com': 'duckduckgo.com', duckduckgo: 'duckduckgo.com', 'sogou.com': 'sogou.com', sogou: 'sogou.com',
    'x.com': 'x.com', x: 'x.com', 'twitter.com': 'x.com', twitter: 'x.com', 't.co': 'x.com',
    'reddit.com': 'reddit.com', reddit: 'reddit.com', 'zhihu.com': 'zhihu.com', zhihu: 'zhihu.com',
    'weibo.com': 'weibo.com', 'weibo.cn': 'weibo.com', weibo: 'weibo.com',
    'bilibili.com': 'bilibili.com', 'b23.tv': 'bilibili.com', bilibili: 'bilibili.com',
    'xiaohongshu.com': 'xiaohongshu.com', 'xhslink.com': 'xiaohongshu.com', xiaohongshu: 'xiaohongshu.com', xhs: 'xiaohongshu.com',
    'youtube.com': 'youtube.com', 'youtu.be': 'youtube.com', youtube: 'youtube.com',
    'telegram.org': 'telegram.org', 't.me': 'telegram.org', telegram: 'telegram.org',
    feishu: 'feishu.cn', lark: 'feishu.cn', 'feishu.cn': 'feishu.cn',
    'weixin.qq.com': 'weixin.qq.com', wechat: 'weixin.qq.com', weixin: 'weixin.qq.com', 'mp.weixin.qq.com': 'mp.weixin.qq.com',
  };
  const value = source.value.toLowerCase();
  if (source.param === 'ref') {
    if (!['xinquji', 'xinquji.com', 'producthunt', 'producthunt.com'].includes(value)) return null;
  } else if (source.param !== 'utm_source') return null;
  return Object.prototype.hasOwnProperty.call(aliases, value) ? { param: source.param, value: aliases[value] } : null;
}

/** Shared with the tracker: retain only a reviewed Android app package, never its path or query. */
export function normalizeAnalyticsAppReferrer(input: unknown): string | null {
  if (typeof input !== 'string' || input.length > 2048 || /[\u0000-\u0020\u007f\\]/.test(input)) return null;
  const match = /^android-app:\/\/([^/?#]+)(?:[/?#]|$)/.exec(input);
  const reviewed = [
    'com.google.android.googlequicksearchbox',
    'com.google.android.gm',
    'org.telegram.messenger',
    'com.reddit.frontpage',
    'com.twitter.android',
    'com.github.android',
    'com.tencent.mm',
    'com.Slack',
    'com.discord',
  ];
  if (!match || !reviewed.includes(match[1])) return null;
  return `android-app://${match[1]}`;
}

/** Legacy dimension key: a prefix distinguishes a link assertion from a reported referrer host. */
export function analyticsAcquisitionSource(referrer: string, linkSource: AnalyticsLinkSource | null): string {
  return referrer === 'direct' && linkSource ? `${linkSource.param}:${linkSource.value}` : referrer;
}

export type AnalyticsSourceEvidence = { sourceParam?: string; sourceValue?: string; sourceEvidence?: string };

/** Historical candidates are supplemental only; they never replace referrer or source counters. */
export function storedLinkSource(row: AnalyticsSourceEvidence): AnalyticsSourceEvidence {
  const source = normalizeAnalyticsLinkSource({ param: row.sourceParam, value: row.sourceValue });
  return source && ['tracker', 'log_candidate'].includes(row.sourceEvidence ?? '')
    ? { sourceParam: source.param, sourceValue: source.value, sourceEvidence: row.sourceEvidence } : {};
}
