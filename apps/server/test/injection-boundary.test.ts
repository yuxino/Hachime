import { expect, it } from 'vitest';
import { injectMetaIntoHtml, injectScriptsIntoHtml } from '../src/utils/html-injector';
import * as cheerio from 'cheerio';

it('runs head additions after charset and every existing CSP declaration, in configured order', () => {
  const page = '<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'self\'"><meta http-equiv="content-security-policy" content="script-src \'self\'"><title>Example</title></head><body><main>Home</main></body></html>';
  const result = injectScriptsIntoHtml(page, [
    { content: 'first()', position: 'head-start' },
    { content: 'second()', position: 'head-start' },
    { content: 'third()', position: 'body-start' },
    { content: 'fourth()', position: 'body-start' },
  ]);
  const $ = cheerio.load(result);
  expect($('head').children().map((_, el) => el.name).get()).toEqual(['meta', 'meta', 'meta', 'script', 'script', 'title']);
  expect($('script').map((_, el) => $(el).text()).get()).toEqual(['first()', 'second()', 'third()', 'fourth()']);
  expect($('meta[http-equiv]').length).toBe(2);
  expect($('body').children().last().is('main')).toBe(true);
});

it('replaces stale runtime fields while preserving unrelated custom metadata', () => {
  const page = '<head><meta name="mofu:version" content="old"><meta name="mofu:project" content="old"><meta name="custom" content="keep"></head>';
  const $ = cheerio.load(injectMetaIntoHtml(page, { version: 5, project: 'fresh' }));
  expect($('meta[name="mofu:version"]').length).toBe(1);
  expect($('meta[name="mofu:project"]').attr('content')).toBe('fresh');
  expect($('meta[name="custom"]').attr('content')).toBe('keep');
});
