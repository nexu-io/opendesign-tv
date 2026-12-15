/**
 * Runtime locale + inline-string translation.
 *
 * Most UI copy in OpenTV is written inline as Chinese + English pairs and is
 * routed through `tx(zh, en, args?)`:
 *   - zh-CN → the Chinese source string
 *   - en-US → the English source string
 *   - every other locale → looked up by the English source string in that
 *     locale's pack (`./locales/<locale>.ts`), falling back to English.
 *
 * Packs for locales other than zh-CN / en-US are code-split and loaded with
 * `loadLocale()` before the locale is applied, so the first paint and every
 * switch render fully translated copy.
 *
 * Placeholders `{0}`, `{1}`… are only substituted when `args` is passed, so
 * literal braces in plain strings (JSON snippets etc.) are left untouched.
 */

export type Locale =
  | 'zh-CN'
  | 'en-US'
  | 'ja-JP'
  | 'ko-KR'
  | 'de-DE'
  | 'fr-FR'
  | 'ru-RU'
  | 'es-ES'
  | 'pt-BR'
  | 'it-IT'
  | 'tr-TR';

/** Display order and native labels (aligned with OpenGame's language menu). */
export const SUPPORTED_LOCALES: ReadonlyArray<{ value: Locale; label: string }> = [
  { value: 'zh-CN', label: '简体中文' },
  { value: 'en-US', label: 'English' },
  { value: 'ja-JP', label: '日本語' },
  { value: 'ko-KR', label: '한국어' },
  { value: 'de-DE', label: 'Deutsch' },
  { value: 'fr-FR', label: 'Français' },
  { value: 'ru-RU', label: 'Русский' },
  { value: 'es-ES', label: 'Español' },
  { value: 'pt-BR', label: 'Português (BR)' },
  { value: 'it-IT', label: 'Italiano' },
  { value: 'tr-TR', label: 'Türkçe' },
];

const LOCALE_SET = new Set<string>(SUPPORTED_LOCALES.map((l) => l.value));

export function isLocale(value: unknown): value is Locale {
  return typeof value === 'string' && LOCALE_SET.has(value);
}

const BY_PRIMARY_TAG: Record<string, Locale> = {
  zh: 'zh-CN',
  en: 'en-US',
  ja: 'ja-JP',
  ko: 'ko-KR',
  de: 'de-DE',
  fr: 'fr-FR',
  ru: 'ru-RU',
  es: 'es-ES',
  pt: 'pt-BR',
  it: 'it-IT',
  tr: 'tr-TR',
};

/** Map a BCP-47 tag (navigator.language, ?lang=, etc.) to a supported locale. */
export function normalizeLocale(tag: string | null | undefined): Locale | null {
  if (!tag) return null;
  // Match on the primary language subtag only, so e.g. `kok-IN` is not read as Korean.
  const primary = tag.trim().toLowerCase().split(/[-_]/)[0];
  return primary && Object.hasOwn(BY_PRIMARY_TAG, primary) ? BY_PRIMARY_TAG[primary] : null;
}

export interface LocalePack {
  /** English inline source string (or explicit tx key) → translation. */
  inline: Record<string, string>;
  /** Translation of the central dictionary (same shape as `en.ts`). */
  dict: unknown;
}

type PackLocale = Exclude<Locale, 'zh-CN' | 'en-US'>;

const PACK_LOADERS: Record<PackLocale, () => Promise<LocalePack>> = {
  'ja-JP': () => import('./locales/ja-JP'),
  'ko-KR': () => import('./locales/ko-KR'),
  'de-DE': () => import('./locales/de-DE'),
  'fr-FR': () => import('./locales/fr-FR'),
  'ru-RU': () => import('./locales/ru-RU'),
  'es-ES': () => import('./locales/es-ES'),
  'pt-BR': () => import('./locales/pt-BR'),
  'it-IT': () => import('./locales/it-IT'),
  'tr-TR': () => import('./locales/tr-TR'),
};

const packs: Partial<Record<Locale, LocalePack>> = {};

/** Load the translation pack for `locale` (no-op for zh-CN / en-US or when cached). */
export async function loadLocale(locale: Locale): Promise<void> {
  if (locale === 'zh-CN' || locale === 'en-US' || packs[locale]) return;
  packs[locale] = await PACK_LOADERS[locale]();
}

const PACK_TIMEOUT_MS = 4000;

/** `loadLocale` that rejects when the pack stalls, so callers can fall back. */
export function loadLocaleWithTimeout(locale: Locale, timeoutMs = PACK_TIMEOUT_MS): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`locale pack timeout: ${locale}`)), timeoutMs);
    loadLocale(locale).then(
      () => {
        clearTimeout(timer);
        resolve();
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export function getLocalePack(locale: Locale): LocalePack | undefined {
  return packs[locale];
}

/** Value for `<html lang>`: bare `en` for English (existing SEO contract), full tags otherwise. */
export function htmlLang(locale: Locale): string {
  return locale === 'en-US' ? 'en' : locale;
}

let current: Locale = 'zh-CN';

export function setRuntimeLocale(locale: Locale): void {
  current = locale;
}

export function getRuntimeLocale(): Locale {
  return current;
}

function format(template: string, args: ReadonlyArray<unknown>): string {
  return template.replace(/\{(\d+)\}/g, (match, index: string) => {
    const i = Number(index);
    return i < args.length ? String(args[i] ?? '') : match;
  });
}

function lookup(locale: Locale, key: string): string | undefined {
  const dict = packs[locale]?.inline;
  // Own keys only: user-provided names such as `__proto__` or `constructor`
  // must never resolve to Object.prototype members.
  return dict && Object.hasOwn(dict, key) ? dict[key] : undefined;
}

/**
 * @param key Optional dictionary key when the same English source string needs
 *   different translations in different places (e.g. "Back" as a navigation
 *   button vs. "Back" as a camera angle).
 */
export function tx(zh: string, en: string, args?: ReadonlyArray<unknown>, key?: string): string {
  let out: string;
  if (current === 'zh-CN') out = zh;
  else if (current === 'en-US') out = en;
  else out = lookup(current, key ?? en) ?? en;
  return args ? format(out, args) : out;
}

/**
 * Label for a preset-like item. Official items go through `tx()`; user-created
 * items (`source: 'user'`) keep the name the user typed and are never looked up
 * in translation packs.
 */
export function txLabel(item: { name: string; nameEn?: string; source?: string }): string {
  const en = item.nameEn || item.name;
  if (item.source === 'user') return current === 'zh-CN' ? item.name : en;
  return tx(item.name, en);
}
