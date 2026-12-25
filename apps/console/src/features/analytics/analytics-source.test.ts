import { describe, expect, it } from 'vitest';
import { describeLinkSource, describeReferrer, validLinkSourceEvidence } from './analytics-source';
import { analyticsReferrerUrl } from './analytics-model';

describe('recorded referrer identity', () => {
  it('shows a recognizable website while preserving its actual source hostname', () => {
    expect(describeReferrer('www.github.com')).toMatchObject({ name: 'GitHub', host: 'www.github.com', category: '开发社区' });
    expect(describeReferrer('gemini.google.com')).toMatchObject({ name: 'Gemini', category: 'AI 助手' });
    expect(describeReferrer('news.ycombinator.com')).toMatchObject({ name: 'Hacker News' });
    expect(describeReferrer('weixin.qq.com')).toMatchObject({ name: '微信', category: '社交' });
    expect(describeReferrer('mp.weixin.qq.com')).toMatchObject({ name: '微信公众号', category: '社交' });
  });
  it('keeps unknown websites literal and does not award brands to lookalikes', () => {
    expect(describeReferrer('github.com.example.org')).toMatchObject({ name: 'github.com.example.org', category: '外部网站' });
    expect(describeReferrer('notgithub.com')).toMatchObject({ name: 'notgithub.com', category: '外部网站' });
  });
  it('does not equate missing referrers with intentional direct visits', () => {
    expect(describeReferrer('direct')).toMatchObject({ name: '来源未知', host: null });
    expect(describeReferrer('internal')).toMatchObject({ category: '站内', host: null });
    expect(describeReferrer('other')).toMatchObject({ category: '其他', host: null });
  });
  it.each(['javascript:alert(1)', 'https://github.com/private?token=secret', 'user:pass@github.com', 'github.com/secret', 'unknown', '__proto__', 'constructor'])('does not display paths, credentials, or invented hosts for %s', value => {
    expect(describeReferrer(value).host).toBeNull();
    expect(describeReferrer(value).name).toBe('来源未知');
  });
});

describe('source evidence display', () => {
  it('distinguishes link markers from browser-reported referrers', () => {
    expect(describeReferrer('utm_source:chatgpt.com')).toMatchObject({ name: 'ChatGPT（链接标记）', host: 'chatgpt.com', evidence: 'utm_source' });
    expect(describeReferrer('ref:producthunt.com')).toMatchObject({ name: 'Product Hunt（链接标记）', evidence: 'ref' });
    expect(describeReferrer('chatgpt.com')).toMatchObject({ name: 'ChatGPT', evidence: 'referrer' });
    expect(describeReferrer('ref:producthunt.com/private?secret')).toMatchObject({ name: '来源未知', host: null });
  });
  it('labels historic hints as unconfirmed log candidates', () => {
    const hint = { sourceParam: 'ref', sourceValue: 'producthunt.com', sourceEvidence: 'log_candidate' };
    expect(describeLinkSource(hint)).toBe('Product Hunt（日志候选 · ref）');
    expect(validLinkSourceEvidence({ ...hint, sourceValue: 'secret?token=private' })).toBe(false);
    expect(describeLinkSource({ ...hint, sourceEvidence: 'confirmed' })).toBeNull();
  });
  it.each([
    ['com.google.android.googlequicksearchbox', 'Google App'],
    ['com.google.android.gm', 'Gmail'],
    ['org.telegram.messenger', 'Telegram'],
    ['com.reddit.frontpage', 'Reddit'],
    ['com.twitter.android', 'X / Twitter'],
    ['com.github.android', 'GitHub'],
    ['com.tencent.mm', '微信'],
    ['com.Slack', 'Slack'],
    ['com.discord', 'Discord'],
  ])('shows the reviewed app %s as app evidence without inventing a website or search origin', (app, name) => {
    const source = `android-app:${app}`;
    expect(describeReferrer(source)).toEqual({ name: `${name}（应用来源）`, label: name, host: null, category: '应用', evidence: 'app' });
    expect(analyticsReferrerUrl(source)).toBeUndefined();
    expect(validLinkSourceEvidence({ sourceParam: 'utm_source', sourceValue: source, sourceEvidence: 'tracker' })).toBe(false);
  });
  it.each([
    'android-app:com.google.android.googlequicksearchbox.fake',
    'android-app:com.example.unreviewed',
    'android-app:__proto__',
    'android-app://com.google.android.googlequicksearchbox',
    'android-app:com.google.android.gm/private?token=secret',
    'utm_source:android-app:com.google.android.gm',
  ])('does not promote unreviewed or malformed app source %s', value => {
    expect(describeReferrer(value)).toEqual({ name: '来源未知', label: '来源未知', host: null, category: '直接 / 未知' });
    expect(analyticsReferrerUrl(value)).toBeUndefined();
  });
  it('keeps general WeChat link tags distinct from official-account web referrals', () => {
    expect(describeReferrer('utm_source:weixin.qq.com')).toMatchObject({ name: '微信（链接标记）', evidence: 'utm_source' });
    expect(describeReferrer('mp.weixin.qq.com')).toMatchObject({ name: '微信公众号', evidence: 'referrer' });
  });
});
