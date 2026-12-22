import { describe, expect, it } from 'vitest';
import { normalizeAnalyticsReferrer } from '../src/analytics/privacy';
import { analyticsAcquisitionSource, normalizeAnalyticsAppReferrer, normalizeAnalyticsLinkSource, storedLinkSource } from '../src/analytics/source';

describe('acquisition evidence', () => {
  it('normalizes reviewed labels and separates link assertions from referrer hosts', () => {
    const source = normalizeAnalyticsLinkSource({ param: 'ref', value: 'ProductHunt' });
    expect(source).toEqual({ param: 'ref', value: 'producthunt.com' });
    expect(analyticsAcquisitionSource('direct', source)).toBe('ref:producthunt.com');
    expect(analyticsAcquisitionSource('github.com', source)).toBe('github.com');
    expect(analyticsAcquisitionSource('internal', source)).toBe('internal');
    expect(analyticsAcquisitionSource('direct', null)).toBe('direct');
  });
  it.each([
    ['reddit', 'reddit.com'], ['twitter', 'x.com'], ['t.co', 'x.com'], ['youtube', 'youtube.com'],
    ['V2EX', 'v2ex.com'], ['zhihu', 'zhihu.com'], ['b23.tv', 'bilibili.com'], ['weibo.cn', 'weibo.com'],
    ['xhslink.com', 'xiaohongshu.com'], ['t.me', 'telegram.org'], ['deepseek', 'chat.deepseek.com'],
    ['gemini', 'gemini.google.com'], ['hackernews', 'news.ycombinator.com'], ['juejin', 'juejin.cn'],
    ['sspai', 'sspai.com'], ['baidu', 'baidu.com'], ['duckduckgo', 'duckduckgo.com'], ['sogou', 'sogou.com'],
    ['wechat', 'weixin.qq.com'], ['mp.weixin.qq.com', 'mp.weixin.qq.com'], ['chat.openai.com', 'chatgpt.com'],
  ])('retains the reviewed UTM channel %s without widening ref', (value, host) => {
    const source = normalizeAnalyticsLinkSource({ param: 'utm_source', value });
    expect(source).toEqual({ param: 'utm_source', value: host });
    expect(analyticsAcquisitionSource('direct', source)).toBe(`utm_source:${host}`);
    expect(normalizeAnalyticsLinkSource({ param: 'ref', value })).toBeNull();
  });
  it.each([
    { param: 'ref', value: 'chatgpt' }, { param: 'utm_campaign', value: 'chatgpt.com' },
    { param: 'utm_source', value: 'https://chatgpt.com/private?token=secret' },
    { param: 'utm_source', value: 'session-secret' }, { param: 'utm_source', value: '__proto__' },
    { param: 'utm_source', value: 'github.com', secret: 'private' },
    { param: 'ref', value: 'producthunt.com.evil.example' }, null,
    { param: 'utm_source', value: 'https://reddit.com' }, { param: 'utm_source', value: 'reddit.com/private' },
    { param: 'utm_source', value: 'reddit?sessionid=private' }, { param: 'utm_source', value: 'reddit.com.evil.example' },
    { param: 'utm_source', value: 'reddit/private' }, { param: 'utm_source', value: 'newsletter-private-id' },
  ])('rejects arbitrary or sensitive data: %j', input => {
    expect(normalizeAnalyticsLinkSource(input)).toBeNull();
  });
  it('exposes historical hints with their uncertainty and drops unsupported evidence', () => {
    expect(storedLinkSource({ sourceParam: 'utm_source', sourceValue: 'chatgpt.com', sourceEvidence: 'log_candidate' }))
      .toEqual({ sourceParam: 'utm_source', sourceValue: 'chatgpt.com', sourceEvidence: 'log_candidate' });
    expect(storedLinkSource({ sourceParam: 'ref', sourceValue: 'producthunt.com', sourceEvidence: 'confirmed' })).toEqual({});
  });
});

describe('explicit Android app referrers', () => {
  it.each(['com.google.android.googlequicksearchbox', 'com.google.android.gm', 'org.telegram.messenger'])('retains only the reviewed package %s with distinct provenance', app => {
    const input = `android-app://${app}/https/www.example.com/private?token=private#private`;
    expect(normalizeAnalyticsAppReferrer(input)).toBe(`android-app://${app}`);
    const source = normalizeAnalyticsReferrer(input, 'site.example');
    expect(source).toBe(`android-app:${app}`);
    expect(analyticsAcquisitionSource(source, { param: 'utm_source', value: 'google.com' })).toBe(source);
    expect(normalizeAnalyticsAppReferrer(`android-app://${app}`)).toBe(`android-app://${app}`);
  });
  it.each([
    'android-app://unknown.private.app', 'android-app://com.google.android.googlequicksearchbox.evil',
    'android-app://private@com.google.android.gm', 'android-app://com.google.android.gm:443',
    'android-app://com.google.android.gm.', 'android-app://com.google.android.%67m',
    'android-app:com.google.android.gm', 'android-app:///com.google.android.gm',
    'android-app://com.google.android.gm\\private', 'android-app://com.google.android.gm\n',
    ' android-app://com.google.android.gm', 'android-app://com.google.android.gm/has space',
    'ios-app://com.google.android.gm', `android-app://com.google.android.gm/${'x'.repeat(2048)}`,
    undefined, 42,
  ])('discards unknown or malformed app origins: %s', input => {
    expect(normalizeAnalyticsAppReferrer(input)).toBeNull();
    expect(normalizeAnalyticsReferrer(input, 'site.example')).toBe('direct');
  });
  it('does not reinterpret web hosts as Android package provenance', () => {
    expect(normalizeAnalyticsAppReferrer('https://com.google.android.gm')).toBeNull();
    expect(normalizeAnalyticsReferrer('https://com.google.android.gm', 'site.example')).toBe('com.google.android.gm');
  });
});
