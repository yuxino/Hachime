const VOID_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

type ValidationResult = {
  valid: boolean;
  error?: string;
};

export function validateHtmlSnippet(input: string | null | undefined): ValidationResult {
  const snippet = input?.trim() || '';
  if (!snippet) {
    return { valid: true };
  }

  const cleaned = snippet
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!doctype[^>]*>/gi, '');

  const tagPattern = /<\/?([a-zA-Z][\w:-]*)(?:\s[^<>]*)?(\/?)>/g;
  const stack: string[] = [];

  for (const match of cleaned.matchAll(tagPattern)) {
    const raw = match[0];
    const tagName = match[1].toLowerCase();
    const isClosing = raw.startsWith('</');
    const isSelfClosing = raw.endsWith('/>') || match[2] === '/' || VOID_TAGS.has(tagName);

    if (isClosing) {
      const current = stack.pop();
      if (!current) {
        return { valid: false, error: `HTML 标签不合法：${raw} 没有对应的开始标签` };
      }

      if (current !== tagName) {
        return {
          valid: false,
          error: `HTML 标签不合法：期望 </${current}>，但遇到了 ${raw}`,
        };
      }

      continue;
    }

    if (!isSelfClosing) {
      stack.push(tagName);
    }
  }

  if (stack.length > 0) {
    return {
      valid: false,
      error: `HTML 标签不合法：存在未闭合标签 <${stack[stack.length - 1]}>`,
    };
  }

  return { valid: true };
}
