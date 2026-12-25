import { locale } from '../../i18n/locale';
import { describeReferrer } from './analytics-source';
import type { AnalyticsBreakdownMetric, AnalyticsDashboard, AnalyticsDashboardFilters, AnalyticsDimension } from '../../types';
import { chineseCity, chineseSubdivision } from './analytics-geography';
import type { BrowserSort } from './browser-directory-types';

export const FILTER_KEYS = ['project', 'path', 'referrer', 'country', 'region', 'city', 'operator', 'device', 'browser', 'os', 'language'] as const;
export const DIMENSION_LABELS: Record<AnalyticsDimension, string> = { project: '项目', path: '页面', referrer: '来源', country: '国家 / 地区', region: '省 / 州', city: '城市', operator: '网络组织', device: '设备', browser: '浏览器', os: '操作系统', language: '语言' };
export const DAY = 86400000;
export function beijingToday(now = new Date()) { return new Date(now.getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10); }
type AnalyticsCalendar = 'Asia/Shanghai' | 'UTC';
export function rangeForDays(days: number, now = new Date(), calendar: AnalyticsCalendar = 'Asia/Shanghai') {
  const to = calendar === 'UTC' ? now.toISOString().slice(0, 10) : beijingToday(now);
  return { from: new Date(Date.parse(to) - (days - 1) * DAY).toISOString().slice(0, 10), to };
}
export function isDate(value: string) { return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value; }
export function validateRange(from: string, to: string, now = new Date(), calendar: AnalyticsCalendar = 'Asia/Shanghai') {
  if (!isDate(from) || !isDate(to)) return '请选择完整、有效的起止日期。';
  if (from > to) return '开始日期不能晚于结束日期。';
  if (to > beijingToday(now)) return '结束日期不能晚于今天（北京时间）。';
  if ((Date.parse(to) - Date.parse(from)) / DAY >= 90) return '一次最多查看 90 天，请缩短日期范围。';
  if (from < rangeForDays(90, now, calendar).from) return '仅保留最近 90 天的统计，请调整开始日期。';
  return null;
}
export function parseAnalyticsSearch(search: string, fixedProject?: string, now = new Date()): AnalyticsDashboardFilters {
  const params = new URLSearchParams(search);
  const section = parseAnalyticsView(search).section;
  const fallback = rangeForDays(section === 'visitors' ? 90 : 7, now, section === 'quality' ? 'UTC' : 'Asia/Shanghai');
  const from = params.get('from') || fallback.from;
  const to = params.get('to') || fallback.to;
  const filters: AnalyticsDashboardFilters = { from, to };
  for (const key of FILTER_KEYS) {
    const value = params.get(key);
    if (value) filters[key] = value;
  }
  if (fixedProject) filters.project = fixedProject;
  return filters;
}
export function analyticsSearch(search: string, filters: AnalyticsDashboardFilters, fixedProject?: string) {
  const params = new URLSearchParams(search);
  for (const key of [...FILTER_KEYS, 'from', 'to'] as const) {
    const value = key === 'project' && fixedProject ? undefined : filters[key];
    if (value) params.set(key, value); else params.delete(key);
  }
  return params.toString();
}

export type AnalyticsViewState = {
  geoView: 'country' | 'region' | 'city';
  techView: 'device' | 'browser' | 'os' | 'language';
  compare: boolean;
  breakdownMetric: AnalyticsBreakdownMetric;
  section: 'visitors' | 'projects' | 'trend' | 'distribution' | 'quality';
  browserActivity?: 'all' | 'repeat' | 'multi' | 'download' | 'outbound';
  browserSearch?: string;
  browserVisitor?: string;
  browserPage?: number;
  browserPageSize?: 25 | 50 | 100;
  browserSort?: BrowserSort;
  browserDensity?: 'compact' | 'comfortable';
  distribution: 'referrer' | 'path' | 'geography' | 'technology' | 'operator';
};

export function parseAnalyticsView(search: string): AnalyticsViewState {
  const params = new URLSearchParams(search);
  const geoView = params.get('geoView');
  const techView = params.get('techView');
  const section = params.get('section');
  const distribution = params.get('distribution');
  const browserActivity = params.get('browserActivity');
  const browserSearch = Array.from(params.get('browserSearch') || '').slice(0, 256).join('').trim();
  const browserVisitor = params.get('browserVisitor');
  const browserPage = params.get('browserPage');
  const page = browserPage && /^[1-9]\d*$/.test(browserPage) ? Number(browserPage) : 1;
  const browserPageSize = params.get('browserPageSize');
  const browserSort = params.get('browserSort');
  return {
    geoView: geoView === 'country' || geoView === 'region' || geoView === 'city'
      ? geoView
      : params.has('region') || params.has('city') ? 'city' : params.has('country') ? 'region' : 'country',
    techView: techView === 'device' || techView === 'browser' || techView === 'os' || techView === 'language'
      ? techView
      : params.has('browser') ? 'browser' : params.has('os') ? 'os' : params.has('language') ? 'language' : 'device',
    compare: params.get('compare') === '1',
    breakdownMetric: params.get('breakdownMetric') === 'uv' ? 'uv' : 'pv',
    section: section === 'visitors' || section === 'projects' || section === 'trend' || section === 'distribution' || section === 'quality' ? section : 'projects',
    ...(browserActivity && ['repeat', 'multi', 'download', 'outbound'].includes(browserActivity) ? { browserActivity: browserActivity as 'repeat' | 'multi' | 'download' | 'outbound' } : {}),
    ...(browserSearch && !Array.from(browserSearch).some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127) ? { browserSearch } : {}),
    ...(browserVisitor && browserVisitor.length <= 198 ? { browserVisitor } : {}),
    browserPage: Number.isInteger(page) && page <= 100_000_000 ? page : 1,
    browserPageSize: browserPageSize === '25' ? 25 : browserPageSize === '100' ? 100 : 50,
    browserSort: browserSort === 'visits' || browserSort === 'pageviews' || browserSort === 'downloads' ? browserSort : 'recent',
    browserDensity: params.get('browserDensity') === 'comfortable' ? 'comfortable' : 'compact',
    distribution: distribution === 'path' || distribution === 'geography' || distribution === 'technology' || distribution === 'operator' ? distribution : 'referrer',
  };
}

export function analyticsViewSearch(search: string, view: AnalyticsViewState) {
  const params = new URLSearchParams(search);
  params.set('geoView', view.geoView);
  params.set('techView', view.techView);
  params.set('compare', view.compare ? '1' : '0');
  params.set('breakdownMetric', view.breakdownMetric);
  params.set('section', view.section);
  params.set('distribution', view.distribution);
  if (view.browserActivity && view.browserActivity !== 'all') params.set('browserActivity', view.browserActivity); else params.delete('browserActivity');
  if (view.browserSearch?.trim()) params.set('browserSearch', view.browserSearch.trim()); else params.delete('browserSearch');
  if (view.browserVisitor) params.set('browserVisitor', view.browserVisitor); else params.delete('browserVisitor');
  if (view.browserPage && view.browserPage > 1) params.set('browserPage', String(view.browserPage)); else params.delete('browserPage');
  if (view.browserPageSize && view.browserPageSize !== 50) params.set('browserPageSize', String(view.browserPageSize)); else params.delete('browserPageSize');
  if (view.browserSort && view.browserSort !== 'recent') params.set('browserSort', view.browserSort); else params.delete('browserSort');
  if (view.browserDensity && view.browserDensity !== 'compact') params.set('browserDensity', view.browserDensity); else params.delete('browserDensity');
  return params.toString();
}

export function dashboardMatchesFilters(data: Pick<AnalyticsDashboard, 'range' | 'filters'>, filters: AnalyticsDashboardFilters) {
  return data.range.from === filters.from && data.range.to === filters.to
    && FILTER_KEYS.every((key) => (data.filters[key] || undefined) === (filters[key] || undefined));
}

export function analyticsPageUrl(baseUrl: string | null | undefined, path: string) {
  // Aggregated/redacted paths are labels, not destinations. Never cross the selected site's origin.
  if (!baseUrl || !path.startsWith('/') || path.startsWith('//') || /[\\?#]/.test(path)
    || path.split('/').some((part) => part.startsWith(':') || [...part].some((char) => '[]*'.includes(char)))) return undefined;
  try {
    const base = new URL(baseUrl);
    if (!['https:', 'http:'].includes(base.protocol) || base.username || base.password) return undefined;
    const target = new URL(path, base);
    return target.origin === base.origin ? target.toString() : undefined;
  } catch { return undefined; }
}

export function analyticsReferrerUrl(host: string) {
  if (['direct', 'internal', 'unknown', 'other'].includes(host) || /[\s/\\?#@]/.test(host)) return undefined;
  try {
    const url = new URL(`https://${host}`);
    return url.hostname && (url.hostname.includes('.') || url.hostname === 'localhost') ? url.toString() : undefined;
  } catch { return undefined; }
}

export function analyticsTimestamp(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '时间未知' : `${new Date(date.getTime() + 8 * 60 * 60 * 1000).toISOString().replace('T', ' ').slice(0, 19)} 北京时间`;
}

const regions: Record<string, string> = { 'CN-BJ': '北京', 'CN-TJ': '天津', 'CN-HE': '河北', 'CN-SX': '山西', 'CN-NM': '内蒙古', 'CN-LN': '辽宁', 'CN-JL': '吉林', 'CN-HL': '黑龙江', 'CN-SH': '上海', 'CN-JS': '江苏', 'CN-ZJ': '浙江', 'CN-AH': '安徽', 'CN-FJ': '福建', 'CN-JX': '江西', 'CN-SD': '山东', 'CN-HA': '河南', 'CN-HB': '湖北', 'CN-HN': '湖南', 'CN-GD': '广东', 'CN-GX': '广西', 'CN-HI': '海南', 'CN-CQ': '重庆', 'CN-SC': '四川', 'CN-GZ': '贵州', 'CN-YN': '云南', 'CN-XZ': '西藏', 'CN-SN': '陕西', 'CN-GS': '甘肃', 'CN-QH': '青海', 'CN-NX': '宁夏', 'CN-XJ': '新疆', 'CN-TW': '台湾', 'CN-HK': '香港', 'CN-MO': '澳门' };
const numericRegions: Record<string, string> = { '11': 'BJ', '12': 'TJ', '13': 'HE', '14': 'SX', '15': 'NM', '21': 'LN', '22': 'JL', '23': 'HL', '31': 'SH', '32': 'JS', '33': 'ZJ', '34': 'AH', '35': 'FJ', '36': 'JX', '37': 'SD', '41': 'HA', '42': 'HB', '43': 'HN', '44': 'GD', '45': 'GX', '46': 'HI', '50': 'CQ', '51': 'SC', '52': 'GZ', '53': 'YN', '54': 'XZ', '61': 'SN', '62': 'GS', '63': 'QH', '64': 'NX', '65': 'XJ', '71': 'TW', '81': 'HK', '82': 'MO' };
const names: Record<string, string> = { unknown: '未知', other: '其他 / 合并记录', direct: '来源未知', internal: '站内访问', desktop: '电脑', mobile: '手机', tablet: '平板', bot: '自动程序', chrome: 'Chrome', safari: 'Safari', firefox: 'Firefox', edge: 'Edge', opera: 'Opera', samsung: 'Samsung Internet', windows: 'Windows', macos: 'macOS', ios: 'iOS', android: 'Android', linux: 'Linux', chromeos: 'ChromeOS' };
export function dimensionValue(dimension: AnalyticsDimension, value: string, country?: string) {
  if (dimension === 'referrer' && /^(utm_source|ref|android-app):/.test(value)) return describeReferrer(value).name;
  if (dimension === 'city' && value !== 'unknown' && value !== 'other') return locale() === 'en' ? value : chineseCity(value, country);
  if (value === '/:other') return '其他页面 / 合并记录';
  if (value === 'ZZ' && dimension === 'country') return '未知地区';
  if (dimension === 'operator' && value === 'unknown') return '未识别组织';
  if (names[value] && (['unknown', 'other'].includes(value) || ['device', 'browser', 'os', 'referrer'].includes(dimension))) return names[value];
  if (dimension === 'region') {
    const normalized = /^CN-\d{2}$/.test(value) && numericRegions[value.slice(3)] ? `CN-${numericRegions[value.slice(3)]}` : value;
    const translated = regions[normalized] || (locale() === 'en' ? undefined : chineseSubdivision(normalized));
    return translated ? `${translated} · ${value}` : value;
  }
  try {
    if (dimension === 'country') return new Intl.DisplayNames([locale()], { type: 'region' }).of(value) || value;
    if (dimension === 'language') return new Intl.DisplayNames([locale()], { type: 'language' }).of(value) || value;
  } catch { /* Preserve unrecognized server codes exactly. */ }
  return value;
}
