// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { AnalyticsSourceEvidence } from './AnalyticsSourceEvidence';

afterEach(cleanup);

it.each(['direct', 'unknown', ''])('explains missing evidence for %s without claiming a direct visit or guessed channel', source => {
  render(<AnalyticsSourceEvidence source={source} />);
  expect(screen.queryByRole('tooltip')).toBeNull();
  expect(screen.queryByText(/没有可用的入口来源记录/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '来源依据：来源未知' }));
  expect(screen.getByRole('tooltip').textContent).toBe('没有可用的入口来源记录；可能是直接打开、来源被隐藏或旧采集未保留，不能确认具体渠道。');
});

it('distinguishes a reported web origin from a forwarded link marker', () => {
  const view = render(<AnalyticsSourceEvidence source="github.com" />);
  fireEvent.click(screen.getByRole('button', { name: '来源依据：GitHub' }));
  expect(screen.getByRole('tooltip').textContent).toContain('浏览器报告的上游网站，URL 路径不保留');
  expect(screen.getByRole('tooltip').textContent).toContain('来源网站：github.com');
  view.rerender(<AnalyticsSourceEvidence source="utm_source:chatgpt.com" />);
  expect(screen.getByRole('tooltip').textContent).toContain('可能被复制转发，不等于确认本次从该平台点击');
  expect(screen.getByRole('tooltip').textContent).toContain('链接参数：utm_source');
  expect(screen.getByRole('tooltip').textContent).not.toContain('浏览器报告的上游网站');
});

it('shows app provenance without converting Google App into Google Search or a destination link', () => {
  render(<AnalyticsSourceEvidence source="android-app:com.google.android.googlequicksearchbox" />);
  fireEvent.click(screen.getByRole('button', { name: '来源依据：Google App（应用来源）' }));
  const tip = screen.getByRole('tooltip');
  expect(tip.textContent).toContain('应用提供的来源标识，不等于具体页面或搜索');
  expect(tip.textContent).toContain('com.google.android.googlequicksearchbox');
  expect(tip.textContent).not.toContain('Google Search');
  expect(tip.querySelector('a')).toBeNull();
});

it('keeps historical log matching explicitly unconfirmed and hides invalid hints', () => {
  const view = render(<AnalyticsSourceEvidence source="direct" linkSource={{ sourceParam: 'ref', sourceValue: 'producthunt.com', sourceEvidence: 'log_candidate' }} />);
  fireEvent.click(screen.getByRole('button', { name: '来源依据：来源未知' }));
  expect(screen.getByRole('tooltip').textContent).toContain('Product Hunt（日志候选 · ref）；按日志时间匹配，尚未确证，不计入来源排行。');
  view.rerender(<AnalyticsSourceEvidence source="direct" linkSource={{ sourceParam: 'ref', sourceValue: 'secret?token=private', sourceEvidence: 'log_candidate' }} />);
  expect(screen.getByRole('tooltip').textContent).not.toContain('private');
  expect(screen.getByRole('tooltip').textContent).not.toContain('日志候选');
});

it.each([['internal', '站内访问', '不能据此确认最初进入网站的外部渠道'], ['other', '其他 / 合并记录', '不能还原具体上游网站']])('retains the limitation of %s instead of inventing a channel', (source, name, explanation) => {
  render(<AnalyticsSourceEvidence source={source} />);
  fireEvent.click(screen.getByRole('button', { name: `来源依据：${name}` }));
  expect(screen.getByRole('tooltip').textContent).toContain(explanation);
});
