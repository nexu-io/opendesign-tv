import { en } from './en';
import { zh } from './zh';
import { getLocalePack, type Locale } from './runtime';

export type { Locale } from './runtime';
export type TranslationDict = typeof zh;

export function getTranslations(locale: Locale): TranslationDict {
  if (locale === 'zh-CN') return zh;
  if (locale === 'en-US') return en as unknown as TranslationDict;
  // Packs are loaded before a locale is applied; English covers a missing pack.
  return (getLocalePack(locale)?.dict ?? en) as unknown as TranslationDict;
}

export { zh, en };
