import { locale } from '../../i18n/locale';
import type { ScriptLibrary } from '../../types';

export const DEFAULT_SCRIPT_CATEGORY = '其他';
export const SCRIPT_CATEGORY_MAX_LENGTH = 50;

export type ScriptCategorySource = Pick<
  ScriptLibrary,
  'name' | 'description' | 'scriptContent'
>;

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

const BUILT_IN_ORDER = [...CATEGORY_RULES.map((rule) => rule.category), DEFAULT_SCRIPT_CATEGORY];

export function suggestScriptCategory(source: ScriptCategorySource): string {
  const haystack = [source.name, source.description, source.scriptContent]
    .filter((value): value is string => typeof value === 'string')
    .join('\n')
    .toLowerCase();

  return CATEGORY_RULES.find((rule) => rule.keywords.some((keyword) => haystack.includes(keyword)))?.category
    || DEFAULT_SCRIPT_CATEGORY;
}

export function normalizeScriptCategory(value: string | null | undefined): string {
  return value?.trim() || DEFAULT_SCRIPT_CATEGORY;
}

export function listScriptCategories(scripts: readonly ScriptLibrary[]): string[] {
  return Array.from(new Set(scripts.map((script) => normalizeScriptCategory(script.category))))
    .sort(compareScriptCategories);
}

export function groupScriptsByCategory(scripts: readonly ScriptLibrary[]) {
  const groups = new Map<string, ScriptLibrary[]>();
  for (const script of scripts) {
    const category = normalizeScriptCategory(script.category);
    groups.set(category, [...(groups.get(category) || []), script]);
  }
  return Array.from(groups, ([category, items]) => ({ category, scripts: items }))
    .sort((left, right) => compareScriptCategories(left.category, right.category));
}

export function compareScriptCategories(left: string, right: string): number {
  const leftIndex = BUILT_IN_ORDER.indexOf(left);
  const rightIndex = BUILT_IN_ORDER.indexOf(right);
  if (leftIndex !== -1 || rightIndex !== -1) {
    if (leftIndex === -1) return 1;
    if (rightIndex === -1) return -1;
    return leftIndex - rightIndex;
  }
  return left.localeCompare(right, locale());
}
