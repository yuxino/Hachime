/// <reference types="node" />
// @vitest-environment jsdom
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AnalyticsBreakdown } from './AnalyticsBreakdown';
import { CountryFlag } from './AnalyticsIdentity';
import flagAssets from './data/country-flags.json';

const files: Record<string, string> = { ...Object.fromEntries(flagAssets.isoCodes.map((code) => [code, code.toLowerCase()])), ...flagAssets.extraCodes };
const assetDirectory = resolve(process.cwd(), 'public/flags', `flag-icons-${flagAssets.version}`);

afterEach(() => { cleanup(); vi.unstubAllEnvs(); });

describe('complete local country and territory identity', () => {
  it('ships every allowed SVG exactly as licensed upstream, without executable or external content', () => {
    expect(flagAssets.version).toBe('7.5.0');
    expect(flagAssets.isoCodes).toHaveLength(249);
    expect(new Set(flagAssets.isoCodes).size).toBe(249);
    expect(flagAssets.isoCodes.every((code) => /^[A-Z]{2}$/.test(code))).toBe(true);
    expect(Object.keys(files)).toHaveLength(257);
    const hashes = JSON.parse(readFileSync(resolve(assetDirectory, 'sha256.json'), 'utf8')) as Record<string, string>;
    const expectedFiles = Object.values(files).map((filename) => `${filename}.svg`).sort();
    expect(readdirSync(resolve(assetDirectory, '4x3')).sort()).toEqual(expectedFiles);
    expect(Object.keys(hashes).sort()).toEqual(expectedFiles);
    for (const filename of expectedFiles) {
      const bytes = readFileSync(resolve(assetDirectory, '4x3', filename));
      expect(createHash('sha256').update(bytes).digest('hex'), filename).toBe(hashes[filename]);
      const svg = new DOMParser().parseFromString(bytes.toString('utf8'), 'image/svg+xml');
      expect(svg.querySelector('parsererror'), filename).toBeNull();
      expect(svg.documentElement.localName, filename).toBe('svg');
      expect(svg.documentElement.namespaceURI, filename).toBe('http://www.w3.org/2000/svg');
      const viewBox = svg.documentElement.getAttribute('viewBox')!.split(/\s+/).map(Number);
      expect(viewBox[2] / viewBox[3], filename).toBeCloseTo(4 / 3, 2);
      expect(svg.querySelector('script, foreignObject, image, iframe'), filename).toBeNull();
      for (const element of svg.querySelectorAll('*')) for (const attr of element.attributes) {
        expect(attr.localName.toLowerCase().startsWith('on'), filename).toBe(false);
        if (attr.localName === 'href') expect(attr.value.startsWith('#'), filename).toBe(true);
        for (const match of attr.value.matchAll(/url\(([^)]+)\)/g)) expect(match[1].replace(/["']/g, '').startsWith('#'), filename).toBe(true);
      }
    }
    expect(readFileSync(resolve(assetDirectory, 'LICENSE'), 'utf8')).toContain('Copyright (c) 2013 Panayiotis Lipiridis');
    expect(readFileSync(resolve(assetDirectory, 'LICENSE'), 'utf8')).toContain('The MIT License (MIT)');
  });

  it('renders an image for all 249 ISO entries and all explicit special codes', () => {
    vi.stubEnv('BASE_URL', './');
    const { container } = render(<>{Object.keys(files).map((country) => <CountryFlag key={country} country={country} />)}</>);
    expect(screen.getAllByRole('img')).toHaveLength(257);
    expect(container.querySelectorAll('img')).toHaveLength(257);
    for (const [index, element] of Array.from(container.querySelectorAll('img')).entries()) {
      expect(element.getAttribute('src')).toBe(`/flags/flag-icons-7.5.0/4x3/${Object.values(files)[index]}.svg`);
      expect(element.alt).toMatch(/旗帜$/);
      expect(element.getAttribute('loading')).toBe('lazy');
    }
    expect(container.textContent).not.toMatch(/[\u{1F1E6}-\u{1F1FF}]/u);
  });

  it('shows real flags for less common countries and territories while retaining Chinese names', () => {
    const { container } = render(<AnalyticsBreakdown title="国家 / 地区" dimension="country" rows={['CA', 'BR', 'KE', 'NP', 'FJ', 'AX', 'BQ', 'PS', 'MO', 'SJ'].map((value) => ({ value, pageViews: 2 }))} total={20} onSelect={vi.fn()} />);
    expect(screen.getByText('加拿大')).toBeTruthy();
    expect(screen.getByText('尼泊尔')).toBeTruthy();
    expect(screen.getByText('斐济')).toBeTruthy();
    expect(screen.getByRole('img', { name: '加拿大旗帜' }).tagName).toBe('IMG');
    expect(container.querySelectorAll('img')).toHaveLength(5);
    expect(screen.queryByRole('textbox', { name: '搜索国家 / 地区' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '查看全部 10 项' }));
    expect(container.querySelectorAll('img')).toHaveLength(10);
    fireEvent.change(screen.getByRole('textbox', { name: '搜索国家 / 地区' }), { target: { value: 'SJ' } });
    expect(container.querySelectorAll('img')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: '收起排行' }));
    expect(container.querySelectorAll('img')).toHaveLength(5);
  });

  it('normalizes case and supports explicit regional extras without guessing unknown country codes', () => {
    render(<><CountryFlag country="cA" /><CountryFlag country="np" /><CountryFlag country="eu" /><CountryFlag country="xk" /><CountryFlag country="ac" /><CountryFlag country="TA" /></>);
    expect(screen.getByRole('img', { name: '加拿大旗帜' }).getAttribute('src')).toMatch(/\/ca\.svg$/);
    expect(screen.getByRole('img', { name: '尼泊尔旗帜' }).getAttribute('src')).toMatch(/\/np\.svg$/);
    expect(screen.getAllByRole('img').map((element) => element.getAttribute('src')?.split('/').at(-1))).toEqual(['ca.svg', 'np.svg', 'eu.svg', 'xk.svg', 'sh-ac.svg', 'sh-ta.svg']);
  });

  it('uses a neutral globe for unknown or malformed codes without requesting invented assets', () => {
    const countries = ['ZZ', 'zz', 'XX', 'QZ', '../../US', 'US?x=1', '', ' US', 'unknown', 'constructor'];
    const { container } = render(<>{countries.map((country) => <CountryFlag key={country} country={country} />)}</>);
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelectorAll('svg')).toHaveLength(countries.length);
    expect(screen.getAllByRole('img', { name: '未知地区' })).toHaveLength(2);
  });

  it('uses the immutable deployment base rather than the stable site root', () => {
    vi.stubEnv('BASE_URL', 'https://assets.example.test/fe-build/mofu/142/');
    render(<CountryFlag country="CA" />);
    expect(screen.getByRole('img', { name: '加拿大旗帜' }).getAttribute('src')).toBe('https://assets.example.test/fe-build/mofu/142/flags/flag-icons-7.5.0/4x3/ca.svg');
  });

  it('keeps local history routes independent of their pathname', () => {
    vi.stubEnv('BASE_URL', './');
    const previous = window.location.href;
    window.history.replaceState(null, '', '/projects/lumen/analytics');
    try {
      render(<CountryFlag country="FJ" />);
      expect((screen.getByRole('img', { name: '斐济旗帜' }) as HTMLImageElement).src).toBe(`${window.location.origin}/flags/flag-icons-7.5.0/4x3/fj.svg`);
    } finally { window.history.replaceState(null, '', previous); }
  });

  it('falls back after load failure and can display a different country or a new release asset', () => {
    vi.stubEnv('BASE_URL', 'https://assets.example.test/fe-build/mofu/142/');
    const { rerender, container } = render(<CountryFlag country="CA" />);
    fireEvent.error(screen.getByRole('img', { name: '加拿大旗帜' }));
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByRole('img', { name: '加拿大旗帜暂不可用' }).tagName.toLowerCase()).toBe('svg');
    rerender(<CountryFlag country="BR" />);
    expect(container.querySelector('img')?.getAttribute('src')).toMatch(/\/br\.svg$/);
    vi.stubEnv('BASE_URL', 'https://assets.example.test/fe-build/mofu/143/');
    rerender(<CountryFlag country="CA" />);
    expect(container.querySelector('img')?.getAttribute('src')).toContain('/143/flags/');
  });
});
