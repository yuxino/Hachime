export type ReferrerDescription = {
  name: string;
  label: string;
  host: string | null;
  evidence?: 'referrer' | 'utm_source' | 'ref' | 'app';
  category: '搜索' | '社交' | '开发社区' | 'AI 助手' | '应用' | '外部网站' | '直接 / 未知' | '站内' | '其他';
};

const sites: { domains: string[]; name: string; category: ReferrerDescription['category'] }[] = [
  { domains: ['producthunt.com'], name: 'Product Hunt', category: '外部网站' },
  { domains: ['xinquji.com'], name: '新趣集', category: '外部网站' },
  { domains: ['doubao.com'], name: '豆包', category: 'AI 助手' },
  { domains: ['github.com'], name: 'GitHub', category: '开发社区' },
  { domains: ['news.ycombinator.com'], name: 'Hacker News', category: '开发社区' },
  { domains: ['v2ex.com'], name: 'V2EX', category: '开发社区' },
  { domains: ['juejin.cn'], name: '掘金', category: '开发社区' },
  { domains: ['sspai.com'], name: '少数派', category: '开发社区' },
  { domains: ['google.com', 'google.com.hk', 'google.co.jp', 'google.co.uk'], name: 'Google', category: '搜索' },
  { domains: ['bing.com'], name: 'Bing', category: '搜索' },
  { domains: ['baidu.com'], name: '百度', category: '搜索' },
  { domains: ['duckduckgo.com'], name: 'DuckDuckGo', category: '搜索' },
  { domains: ['sogou.com'], name: '搜狗', category: '搜索' },
  { domains: ['x.com', 'twitter.com', 't.co'], name: 'X / Twitter', category: '社交' },
  { domains: ['reddit.com'], name: 'Reddit', category: '社交' },
  { domains: ['weibo.com', 'weibo.cn'], name: '微博', category: '社交' },
  { domains: ['zhihu.com'], name: '知乎', category: '社交' },
  { domains: ['bilibili.com', 'b23.tv'], name: '哔哩哔哩', category: '社交' },
  { domains: ['xiaohongshu.com', 'xhslink.com'], name: '小红书', category: '社交' },
  { domains: ['mp.weixin.qq.com'], name: '微信公众号', category: '社交' },
  { domains: ['weixin.qq.com'], name: '微信', category: '社交' },
  { domains: ['youtube.com', 'youtu.be'], name: 'YouTube', category: '社交' },
  { domains: ['t.me', 'telegram.org'], name: 'Telegram', category: '社交' },
  { domains: ['chatgpt.com', 'chat.openai.com'], name: 'ChatGPT', category: 'AI 助手' },
  { domains: ['claude.ai'], name: 'Claude', category: 'AI 助手' },
  { domains: ['perplexity.ai'], name: 'Perplexity', category: 'AI 助手' },
  { domains: ['gemini.google.com'], name: 'Gemini', category: 'AI 助手' },
  { domains: ['chat.deepseek.com'], name: 'DeepSeek', category: 'AI 助手' },
];

// Keep app identity separate from a website or search engine. These exact packages
// match the server's reviewed Android referrer allowlist; never guess from a suffix.
const apps: Record<string, string> = {
  'com.google.android.googlequicksearchbox': 'Google App',
  'com.google.android.gm': 'Gmail',
  'org.telegram.messenger': 'Telegram',
  'com.reddit.frontpage': 'Reddit',
  'com.twitter.android': 'X / Twitter',
  'com.github.android': 'GitHub',
  'com.tencent.mm': '微信',
  'com.Slack': 'Slack',
  'com.discord': 'Discord',
};
const unknownSource = (): ReferrerDescription => ({ name: '来源未知', label: '来源未知', host: null, category: '直接 / 未知' });

export function describeReferrer(value: string): ReferrerDescription {
  const special: Record<string, Pick<ReferrerDescription, 'name' | 'category'>> = {
    direct: { name: '来源未知', category: '直接 / 未知' },
    internal: { name: '站内访问', category: '站内' },
    unknown: { name: '来源未知', category: '直接 / 未知' },
    other: { name: '其他 / 合并记录', category: '其他' },
  };
  if (Object.hasOwn(special, value)) return { ...special[value], label: special[value].name, host: null };
  if (value.startsWith('android-app:')) {
    const key = value.slice('android-app:'.length);
    const label = Object.hasOwn(apps, key) ? apps[key] : undefined;
    return label ? { name: `${label}（应用来源）`, label, host: null, category: '应用', evidence: 'app' } : unknownSource();
  }
  const marker = /^(utm_source|ref):(.+)$/.exec(value);
  const evidence = marker ? marker[1] as 'utm_source' | 'ref' : 'referrer';
  if (marker) value = marker[2];
  let host: string;
  try {
    if (/[\s/\\?#@:%]/.test(value) || !value.includes('.')) throw new Error('Not a recorded hostname');
    host = new URL(`https://${value}`).hostname.toLowerCase().replace(/\.$/, '');
    if (!/^[a-z0-9.-]+$/.test(host)) throw new Error('Not a hostname');
  } catch {
    return unknownSource();
  }
  // Prefer the most specific known domain; unrelated suffixes never inherit a brand.
  const site = sites.flatMap(site => site.domains.map(domain => ({ ...site, domain })))
    // Other subdomains of search providers can host mail, documents or unrelated products.
    .filter(site => host === site.domain || (site.category === '搜索'
      ? host === `www.${site.domain}`
      : host.endsWith(`.${site.domain}`)))
    .sort((a, b) => b.domain.length - a.domain.length)[0];
  const name = site?.name || host;
  return { name: marker ? `${name}（链接标记）` : name, label: name, host, category: site?.category || '外部网站', evidence };
}

export type LinkSourceEvidence = { sourceParam?: string; sourceValue?: string; sourceEvidence?: string };

export function validLinkSourceEvidence(value: LinkSourceEvidence): boolean {
  if ([value.sourceParam, value.sourceValue, value.sourceEvidence].every(field => field === undefined)) return true;
  return ['utm_source', 'ref'].includes(value.sourceParam ?? '') && ['tracker', 'log_candidate'].includes(value.sourceEvidence ?? '')
    && typeof value.sourceValue === 'string' && value.sourceValue.length <= 100
    && describeReferrer(value.sourceValue).host === value.sourceValue;
}

export function describeLinkSource(value: LinkSourceEvidence | undefined): string | null {
  if (!value || !value.sourceParam || !validLinkSourceEvidence(value)) return null;
  const name = describeReferrer(value.sourceValue!).name;
  return `${name}（${value.sourceEvidence === 'log_candidate' ? '日志候选' : '链接标记'} · ${value.sourceParam}）`;
}
