import { useLayoutEffect } from 'react';
import { message, useLocale } from './locale';

export function DocumentLanguage() {
  const language = useLocale();
  useLayoutEffect(() => {
    document.documentElement.lang = language;
    document.title = message('Hachime · 发布控制台');
  }, [language]);
  return null;
}
