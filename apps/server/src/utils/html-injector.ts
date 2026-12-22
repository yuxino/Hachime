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
  
  for (const script of scripts) {
    if (!script.content?.trim()) continue;

    // 检测内容是否已经包含script标签，如果有则直接使用，否则包裹script标签
    let scriptTag: string;
    const trimmedContent = script.content.trim();
    if (trimmedContent.startsWith('<script') && trimmedContent.endsWith('</script>')) {
      scriptTag = script.content;
    } else {
      scriptTag = `<script>${script.content}</script>`;
    }
    
    switch (script.position) {
      case 'head-start':
        $('head').prepend(scriptTag);
        break;
      case 'head-end':
        $('head').append(scriptTag);
        break;
      case 'body-start':
        $('body').prepend(scriptTag);
        break;
      case 'body-end':
        $('body').append(scriptTag);
        break;
      default:
        // 默认注入到head末尾
        $('head').append(scriptTag);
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
