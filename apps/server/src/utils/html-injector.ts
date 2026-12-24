import * as cheerio from 'cheerio';
import { InjectPosition } from '../entities/project-script-config.entity';

type ScriptToInject = {
  content: string;
  position: InjectPosition;
};

type HtmlMetaPayload = Record<string, string | number | boolean | null | undefined>;

export function injectScriptsIntoHtml(
  html: string,
  scripts: ScriptToInject[]
): string {
  if (!scripts || scripts.length === 0) {
    return html;
  }

  const $ = cheerio.load(html);
  const positions = new Map<string, string[]>();
  for (const script of scripts) {
    const raw = script.content?.trim();
    if (!raw) continue;
    const tag = /^<script(?:\s|>)/i.test(raw) && /<\/script>$/i.test(raw)
      ? script.content : '<script>' + script.content + '</script>';
    const tags = positions.get(script.position) ?? [];
    tags.push(tag);
    positions.set(script.position, tags);
  }
  // Inserting each entry with prepend would reverse the configured order.
  for (const [position, tags] of positions) {
    const markup = tags.join('\n');
    switch (position) {
      case 'head-start': {
        // A meta CSP applies only to markup after the declaration. Do not put
        // user extensions ahead of the existing policy or charset.
        const last = $('head > meta').filter((_, item) => {
          const meta = $(item);
          const directive = meta.attr('http-equiv')?.trim().toLowerCase();
          return meta.is('[charset]') || directive === 'content-type'
            || directive === 'content-security-policy';
        }).last();
        if (last.length) last.after(markup);
        else $('head').prepend(markup);
        break;
      }
      case 'body-start': $('body').prepend(markup); break;
      case 'body-end': $('body').append(markup); break;
      default: $('head').append(markup);
    }
  }

  return $.html();
}

export function injectMetaIntoHtml(html: string, payload: HtmlMetaPayload): string {
  const $ = cheerio.load(html);
  const head = $('head');

  if (head.length === 0) {
    return html;
  }

  head.find('meta[data-mofu-runtime-meta="true"]').remove();

  const names = new Set(Object.keys(payload).map(key => 'mofu:' + key));
  head.find('meta[name]').filter((_, item) => names.has($(item).attr('name') ?? '')).remove();

  Object.entries(payload).forEach(([key, value]) => {
    if (value === null || value === undefined || value === '') {
      return;
    }

    head.append(
      `<meta data-mofu-runtime-meta="true" name="mofu:${key}" content="${escapeHtmlAttribute(String(value))}">`,
    );
  });

  return $.html();
}

function escapeHtmlAttribute(value: string) {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}
