type LocalizedNames = { 'zh-CN'?: string; en?: string };
export type AnalyticsSubdivision = { iso_code?: string; names?: LocalizedNames };

export function boundedLocationName(value: unknown, limit = 128): string {
  if (typeof value !== 'string') return 'unknown';
  return value.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, limit) || 'unknown';
}

// These application keys match the existing province labels in the admin UI. Only
// subdivision names from the API response are considered, never city/locale/IP guesses.
const provinceRows = [
  ['HE', 'Hebei', '河北'], ['SX', 'Shanxi', '山西'], ['LN', 'Liaoning', '辽宁'],
  ['JL', 'Jilin', '吉林'], ['HL', 'Heilongjiang', '黑龙江'], ['JS', 'Jiangsu', '江苏'],
  ['ZJ', 'Zhejiang', '浙江'], ['AH', 'Anhui', '安徽'], ['FJ', 'Fujian', '福建'],
  ['JX', 'Jiangxi', '江西'], ['SD', 'Shandong', '山东'], ['HA', 'Henan', '河南'],
  ['HB', 'Hubei', '湖北'], ['HN', 'Hunan', '湖南'], ['GD', 'Guangdong', '广东'],
  ['HI', 'Hainan', '海南'], ['SC', 'Sichuan', '四川'], ['GZ', 'Guizhou', '贵州'],
  ['YN', 'Yunnan', '云南'], ['SN', 'Shaanxi', '陕西'], ['GS', 'Gansu', '甘肃'],
  ['QH', 'Qinghai', '青海'], ['TW', 'Taiwan', '台湾'],
] as const;
const municipalities = [['BJ', 'Beijing', '北京'], ['TJ', 'Tianjin', '天津'], ['SH', 'Shanghai', '上海'], ['CQ', 'Chongqing', '重庆']] as const;
const autonomousAndSpecial = [
  ['NM', 'Inner Mongolia', 'Inner Mongolia Autonomous Region', 'Nei Mongol', 'Nei Menggu', '内蒙古', '内蒙古自治区'],
  ['GX', 'Guangxi', 'Guangxi Zhuang Autonomous Region', '广西', '广西壮族自治区'],
  ['XZ', 'Tibet', 'Tibet Autonomous Region', 'Xizang', 'Xizang Autonomous Region', '西藏', '西藏自治区'],
  ['NX', 'Ningxia', 'Ningxia Hui Autonomous Region', '宁夏', '宁夏回族自治区'],
  ['XJ', 'Xinjiang', 'Xinjiang Uygur Autonomous Region', 'Xinjiang Uyghur Autonomous Region', 'Xinjiang Uighur Autonomous Region', '新疆', '新疆维吾尔自治区'],
  ['HK', 'Hong Kong', 'Hong Kong SAR', 'Hong Kong Special Administrative Region', '香港', '香港特别行政区'],
  ['MO', 'Macao', 'Macau', 'Macao SAR', 'Macau SAR', 'Macao Special Administrative Region', 'Macau Special Administrative Region', '澳门', '澳门特别行政区'],
] as const;
const nameKey = (value: string) => value.normalize('NFKC').toLowerCase().replace(/[\s._-]/g, '');
const chineseSubdivisionCodes = new Map<string, string>();
function register(code: string, aliases: string[]) {
  for (const alias of aliases) chineseSubdivisionCodes.set(nameKey(alias), `CN-${code}`);
}
for (const [code, english, chinese] of provinceRows) register(code, [english, `${english} Province`, chinese, `${chinese}省`]);
for (const [code, english, chinese] of municipalities) register(code, [english, `${english} Municipality`, `${english} Shi`, chinese, `${chinese}市`]);
for (const [code, ...aliases] of autonomousAndSpecial) register(code, [...aliases]);

export function normalizeAnalyticsSubdivision(country: string, subdivision?: AnalyticsSubdivision): string {
  if (country === 'ZZ' || !/^[A-Z]{2}$/.test(country)) return 'unknown';
  if (typeof subdivision?.iso_code === 'string' && /^[A-Za-z0-9]{1,3}$/.test(subdivision.iso_code)) {
    return `${country}-${subdivision.iso_code.toUpperCase()}`;
  }
  const names = [boundedLocationName(subdivision?.names?.['zh-CN'], 125), boundedLocationName(subdivision?.names?.en, 125)];
  if (country === 'CN') {
    for (const name of names) {
      const code = chineseSubdivisionCodes.get(nameKey(name));
      if (code) return code;
    }
  }
  const knownName = names.find((name) => name !== 'unknown');
  // ':' intentionally distinguishes a retained name from an ISO subdivision code.
  return knownName ? `${country}:${knownName}` : 'unknown';
}
