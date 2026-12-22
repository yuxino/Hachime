// @vitest-environment jsdom

import DOMPurify from 'dompurify';
import { afterEach, describe, expect, it } from 'vitest';

afterEach(() => {
  DOMPurify.removeAllHooks();
  document.body.replaceChildren();
});

describe('editor sanitizer', () => {
  it('retains editor documentation markup while stripping executable attributes and URLs', () => {
    const fragment = DOMPurify.sanitize('<p><strong>HTML</strong> <a href="https://example.com/docs">Docs</a><a href="javascript:alert(1)">Unsafe</a><img src="x" onerror="alert(1)"></p>', { RETURN_DOM_FRAGMENT: true });
    expect(fragment.querySelector('strong')?.textContent).toBe('HTML');
    expect(fragment.querySelector('a')?.getAttribute('href')).toBe('https://example.com/docs');
    expect(fragment.querySelectorAll('a')[1].hasAttribute('href')).toBe(false);
    expect(fragment.querySelector('img')?.hasAttribute('onerror')).toBe(false);
  });

  it('neutralizes event handlers when a sanitization hook detaches a subtree', () => {
    const root = document.createElement('div');
    root.innerHTML = '<section id="wrapper-subtree"><img src="x" onerror="alert(1)"></section>';
    document.body.append(root);
    const image = root.querySelector('img')!;
    DOMPurify.addHook('afterSanitizeAttributes', node => {
      if (node.id === 'wrapper-subtree') node.remove();
    });

    DOMPurify.sanitize(root, { IN_PLACE: true });

    expect(root.querySelector('section')).toBeNull();
    expect(image.hasAttribute('onerror')).toBe(false);
  });
});
