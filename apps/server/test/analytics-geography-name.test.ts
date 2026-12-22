import { describe, expect, it } from 'vitest';
import { normalizeAnalyticsSubdivision } from '../src/analytics/geography-name';

const provinces = [
  ['河北省', 'HE'], ['山西省', 'SX'], ['辽宁省', 'LN'], ['吉林省', 'JL'], ['黑龙江省', 'HL'],
  ['江苏省', 'JS'], ['浙江省', 'ZJ'], ['安徽省', 'AH'], ['福建省', 'FJ'], ['江西省', 'JX'],
  ['山东省', 'SD'], ['河南省', 'HA'], ['湖北省', 'HB'], ['湖南省', 'HN'], ['广东省', 'GD'],
  ['海南省', 'HI'], ['四川省', 'SC'], ['贵州省', 'GZ'], ['云南省', 'YN'], ['陕西省', 'SN'],
  ['甘肃省', 'GS'], ['青海省', 'QH'], ['台湾省', 'TW'], ['北京市', 'BJ'], ['天津市', 'TJ'],
  ['上海市', 'SH'], ['重庆市', 'CQ'], ['内蒙古自治区', 'NM'], ['广西壮族自治区', 'GX'],
  ['西藏自治区', 'XZ'], ['宁夏回族自治区', 'NX'], ['新疆维吾尔自治区', 'XJ'],
  ['香港特别行政区', 'HK'], ['澳门特别行政区', 'MO'],
];

describe('API subdivision name compatibility', () => {
  it.each(provinces)('normalizes %s to the existing admin province key CN-%s', (name, code) => {
    expect(normalizeAnalyticsSubdivision('CN', { names: { 'zh-CN': name } })).toBe(`CN-${code}`);
  });
  it.each([
    ['Zhejiang', 'ZJ'], ['Shandong', 'SD'], ['Shanxi', 'SX'], ['Shaanxi', 'SN'],
    ['Inner Mongolia Autonomous Region', 'NM'], ['Guangxi Zhuang Autonomous Region', 'GX'],
    ['Xizang Autonomous Region', 'XZ'], ['Tibet Autonomous Region', 'XZ'],
    ['Ningxia Hui Autonomous Region', 'NX'], ['Xinjiang Uygur Autonomous Region', 'XJ'],
    ['Xinjiang Uyghur Autonomous Region', 'XJ'], ['Macao Special Administrative Region', 'MO'],
  ])('recognizes API English name %s', (name, code) => {
    expect(normalizeAnalyticsSubdivision('CN', { names: { en: name } })).toBe(`CN-${code}`);
  });
  it('preserves existing codes and distinguishes name fallback from ISO codes', () => {
    expect(normalizeAnalyticsSubdivision('CN', { iso_code: '33', names: { en: 'Zhejiang' } })).toBe('CN-33');
    expect(normalizeAnalyticsSubdivision('US', { iso_code: 'CA', names: { en: 'California' } })).toBe('US-CA');
    expect(normalizeAnalyticsSubdivision('US', { names: { en: 'California' } })).toBe('US:California');
    expect(normalizeAnalyticsSubdivision('US', { names: { en: 'Zhejiang' } })).toBe('US:Zhejiang');
    expect(normalizeAnalyticsSubdivision('ZZ', { names: { en: 'California' } })).toBe('unknown');
    expect(normalizeAnalyticsSubdivision('US', { names: { en: '\0' + 'x'.repeat(200) } })).toBe('US:' + 'x'.repeat(125));
  });
});
