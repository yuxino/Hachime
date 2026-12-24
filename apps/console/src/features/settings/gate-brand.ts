export type GateBrand = {
  theme: 'plain' | 'cat';
  layout: 'card' | 'split';
  accent: string;
  title: string;
  subtitle: string;
  titleEn: string;
  subtitleEn: string;
  logo: string;
};
export type GateSettings = { brand: GateBrand | null; sso?: 'required' | 'off' };

export const accents = { plain: '#202124', cat: '#5b4bc4' };
export const defaultBrand: GateBrand = {
  theme: 'plain', layout: 'card', accent: accents.plain,
  title: '', subtitle: '', titleEn: '', subtitleEn: '', logo: '',
};
export const validAccent = (value: string) => /^#[\da-f]{6}$/i.test(value);

export function buttonColor(accent: string) {
  const [r, g, b] = [1, 3, 5].map(index => {
    const channel = parseInt(accent.slice(index, index + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? '#000' : '#fff';
}

export function invalidCopy(value: string, limit: number) {
  // Disallow HTML delimiters and invisible control or bidi overrides, matching the API.
  return Array.from(value).length > limit || /[<>\p{Cc}\p{Cs}\u2028-\u202e\u2066-\u2069]/u.test(value);
}

const prefix = 'data:image/png;base64,';
const maxLogoBytes = 32 * 1024;

function validPng(url: string) {
  if (!url.startsWith(prefix) || url.length > prefix.length + 4 * Math.ceil(maxLogoBytes / 3)) return false;
  const encoded = url.slice(prefix.length);
  let raw: string;
  try { raw = atob(encoded); } catch { return false; }
  if (raw.length > maxLogoBytes || btoa(raw) !== encoded || !raw.startsWith('\x89PNG\r\n\x1a\n')) return false;
  const view = new DataView(Uint8Array.from(raw, ch => ch.charCodeAt(0)).buffer);
  let hasData = false;
  for (let start = 8; start + 12 <= raw.length;) {
    const length = view.getUint32(start);
    const type = raw.slice(start + 4, start + 8);
    const end = start + length + 12;
    if (end > raw.length || ['acTL', 'fcTL', 'fdAT'].includes(type)) return false;
    if (start === 8) {
      if (type !== 'IHDR' || length !== 13) return false;
      const width = view.getUint32(16);
      const height = view.getUint32(20);
      if (!width || !height || width > 512 || height > 512) return false;
    } else if (type === 'IHDR') return false;
    if (type === 'IDAT' && length) hasData = true;
    if (type === 'IEND') return hasData && length === 0 && end === raw.length;
    start = end;
  }
  return false;
}

export async function readLogo(file: File) {
  if (file.size > maxLogoBytes || !file.size || (file.type && file.type !== 'image/png')) throw new Error();
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = reader.onabort = () => reject(new Error());
    reader.onload = () => resolve(prefix + String(reader.result).split(',')[1]);
    reader.readAsDataURL(file);
  });
  if (!validPng(url)) throw new Error();
  // Decode locally after bounding the dimensions. The API checks the full
  // stream and removes ancillary chunks before returning the saved logo.
  const image = new Image();
  if (image.decode) {
    image.src = url;
    await image.decode();
  }
  return url;
}

export function parseGateSettings(data: GateSettings): GateSettings {
  if (data?.sso !== undefined && data.sso !== 'off' && data.sso !== 'required') throw new Error();
  if (data?.brand === null) return { brand: null, sso: data.sso };
  if (!data?.brand || typeof data.brand !== 'object') throw new Error();
  const { theme, layout, accent, title, subtitle, titleEn, subtitleEn, logo } = data.brand;
  if ((theme !== 'plain' && theme !== 'cat') || (layout !== 'card' && layout !== 'split') ||
      typeof accent !== 'string' || !validAccent(accent) || typeof logo !== 'string' || (logo && !validPng(logo)) ||
      [title, titleEn].some(value => typeof value !== 'string' || invalidCopy(value, 48)) ||
      [subtitle, subtitleEn].some(value => typeof value !== 'string' || invalidCopy(value, 140))) throw new Error();
  return { brand: { theme, layout, accent, title, subtitle, titleEn, subtitleEn, logo }, sso: data.sso };
}
