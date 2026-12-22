import subdivisionNames from './data/subdivisions-zh.json';

const subdivisions: Record<string, string> = subdivisionNames;
// Ambiguous romanizations such as Suzhou and Fuzhou remain unchanged without a subdivision.
const cities: Record<string, string> = {
  Beijing: '北京', Shanghai: '上海', Tianjin: '天津', Chongqing: '重庆', Guangzhou: '广州', Shenzhen: '深圳', Hangzhou: '杭州', Nanjing: '南京', Chengdu: '成都', Wuhan: '武汉', Jinan: '济南', Harbin: '哈尔滨', Zhengzhou: '郑州', Ningbo: '宁波', Qingdao: '青岛', Xiamen: '厦门', Wuxi: '无锡', Kunming: '昆明', Changsha: '长沙', Shenyang: '沈阳', Dalian: '大连', Changchun: '长春', Hefei: '合肥', Nanchang: '南昌', Nanning: '南宁', Guiyang: '贵阳', Taiyuan: '太原', Shijiazhuang: '石家庄', Lanzhou: '兰州', Xining: '西宁', Haikou: '海口', Urumqi: '乌鲁木齐', Hohhot: '呼和浩特', Yinchuan: '银川', Lhasa: '拉萨', "Xi'an": '西安', Xian: '西安',
  'Hong Kong': '香港', Macau: '澳门', Macao: '澳门', Taipei: '台北', Kaohsiung: '高雄', Taichung: '台中',
  Tokyo: '东京', Osaka: '大阪', Kyoto: '京都', Yokohama: '横滨', Nagoya: '名古屋', Sapporo: '札幌', Fukuoka: '福冈', Seoul: '首尔', Busan: '釜山', Singapore: '新加坡', Bangkok: '曼谷', 'Kuala Lumpur': '吉隆坡', Jakarta: '雅加达', Manila: '马尼拉', Hanoi: '河内', 'Ho Chi Minh City': '胡志明市',
  'San Francisco': '旧金山', 'Los Angeles': '洛杉矶', 'New York': '纽约', Seattle: '西雅图', Chicago: '芝加哥', Boston: '波士顿', Dallas: '达拉斯', Houston: '休斯敦', Atlanta: '亚特兰大', Miami: '迈阿密', 'Las Vegas': '拉斯维加斯', 'San Jose': '圣何塞', 'Washington, D.C.': '华盛顿哥伦比亚特区', Toronto: '多伦多', Vancouver: '温哥华', Montreal: '蒙特利尔', Ottawa: '渥太华',
  London: '伦敦', Manchester: '曼彻斯特', Edinburgh: '爱丁堡', Paris: '巴黎', Berlin: '柏林', Frankfurt: '法兰克福', Munich: '慕尼黑', Amsterdam: '阿姆斯特丹', Dublin: '都柏林', Zurich: '苏黎世', Geneva: '日内瓦', Stockholm: '斯德哥尔摩', Oslo: '奥斯陆', Helsinki: '赫尔辛基', Copenhagen: '哥本哈根', Madrid: '马德里', Barcelona: '巴塞罗那', Rome: '罗马', Milan: '米兰', Lisbon: '里斯本', Vienna: '维也纳', Prague: '布拉格', Warsaw: '华沙', Moscow: '莫斯科',
  Sydney: '悉尼', Melbourne: '墨尔本', Brisbane: '布里斯班', Perth: '珀斯', Auckland: '奥克兰', Wellington: '惠灵顿', Dubai: '迪拜', Mumbai: '孟买', 'New Delhi': '新德里', Bengaluru: '班加罗尔', Bangalore: '班加罗尔', Cairo: '开罗', Johannesburg: '约翰内斯堡', 'Cape Town': '开普敦', 'São Paulo': '圣保罗', 'Sao Paulo': '圣保罗', 'Buenos Aires': '布宜诺斯艾利斯', 'Mexico City': '墨西哥城',
};

const namedRegions: Record<string, string> = {
  'US:California': 'usca', 'US:New York': 'usny', 'US:Washington': 'uswa', 'US:Virginia': 'usva', 'US:Texas': 'ustx', 'US:Oregon': 'usor',
  'JP:Tokyo': 'jp13', 'JP:Osaka': 'jp27', 'JP:Kanagawa': 'jp14', 'CA:Ontario': 'caon', 'CA:British Columbia': 'cabc',
  'AU:New South Wales': 'aunsw', 'AU:Victoria': 'auvic',
};

export function chineseSubdivision(value: string): string | undefined {
  const key = namedRegions[value] || (/^[A-Z]{2}-[A-Z0-9]{1,3}$/i.test(value) ? value.replace('-', '').toLowerCase() : '');
  return key ? subdivisions[key] : undefined;
}

export function chineseCity(value: string, country?: string): string {
  if (country && ['ZZ', 'unknown', 'other'].includes(country)) return value;
  return cities[value] || value;
}
