export const DEFAULT_SCRIPT_CATEGORY = '其他';
export const SCRIPT_CATEGORY_MAX_LENGTH = 50;

export type ScriptCategorySource = {
  name?: string | null;
  description?: string | null;
  scriptContent?: string | null;
};

const CATEGORY_RULES: readonly { category: string; keywords: readonly string[] }[] = [
  {
    category: '监控',
    keywords: [
      'clarity', 'analytics', 'google tag', 'gtag', 'gtm', 'plausible', 'umami',
      'sentry', 'monitor', 'telemetry', 'tracking', 'statistics', '监控', '埋点', '统计', '分析',
    ],
  },
  {
    category: '营销',
    keywords: [
      'adsense', 'advert', 'campaign', 'conversion', 'marketing', 'pixel',
      '广告', '营销', '转化', '投放',
    ],
  },
  {
    category: '体验',
    keywords: [
      'chat', 'support', 'feedback', 'widget', 'intercom', 'crisp', 'search',
      'theme', 'accessibility', '客服', '聊天', '反馈', '搜索', '交互', '体验',
    ],
  },
  {
    category: '内容',
    keywords: [
      'markdown', 'content', 'schema.org', 'structured data', 'seo', 'meta tag',
      '内容', '结构化数据', '搜索优化',
    ],
  },
  {
    category: '基础',
    keywords: [
      'polyfill', 'redirect', 'security', 'captcha', 'cdn', 'font', 'performance',
      'optimiz', '基础', '安全', '验证码', '字体', '性能', '重定向',
    ],
  },
];

export function suggestScriptCategory(source: ScriptCategorySource): string {
  const haystack = [source.name, source.description, source.scriptContent]
    .filter((value): value is string => typeof value === 'string')
    .join('\n')
    .toLowerCase();

  for (const rule of CATEGORY_RULES) {
    if (rule.keywords.some((keyword) => haystack.includes(keyword))) {
      return rule.category;
    }
  }

  return DEFAULT_SCRIPT_CATEGORY;
}

export function normalizeScriptCategory(value: unknown): string {
  const category = typeof value === 'string' ? value.trim() : '';
  if (!category) {
    return DEFAULT_SCRIPT_CATEGORY;
  }
  if (category.length > SCRIPT_CATEGORY_MAX_LENGTH) {
    throw new Error(`分类名不能超过 ${SCRIPT_CATEGORY_MAX_LENGTH} 个字符`);
  }
  if (/\p{Cc}/u.test(category)) {
    throw new Error('分类名不能包含控制字符');
  }
  return category;
}
