import {
  defaultMessages,
  type BMeshMessages,
  type BMeshMessageValue,
  type CldrVariantRecord,
  type GridApi,
} from "@bmesh/core";
import type { TFunction } from "i18next";

/**
 * The structural `t` shape the bridge consumes. A raw i18next instance exposes the overloaded
 * `TFunction`; a hand-rolled slice/wrapper can supply the simpler explicit signature. The union of
 * both keeps a raw instance assignable under `exactOptionalPropertyTypes` while still letting a
 * minimal wrapper satisfy the contract.
 */
export type I18nextTFunction =
  | TFunction
  | ((key: string, options?: { defaultValue?: string; count?: number }) => string);

/** The minimal slice of an i18next instance the bridge reads. Compatible with i18next ^26.3.0. */
export interface I18nextLike {
  /** The active language; may be `undefined` before `init()` resolves. */
  language: string | undefined;
  t: I18nextTFunction;
  on(event: "languageChanged", handler: (lng: string) => void): void;
  off?(event: "languageChanged", handler: (lng: string) => void): void;
}

export interface BindGridToI18nextOptions {
  /** i18next namespace; prefixed as `${namespace}:${key}` when reading. */
  namespace?: string;
  /** Key prefix applied before the namespace separator, e.g. "bmesh". */
  keyPrefix?: string;
  /** Sync the grid locale from `i18n.language`. Default true. */
  syncLocale?: boolean;
  /** Map an i18next language (e.g. "de") to a BCP-47 locale (e.g. "de-DE"). */
  mapLanguageToLocale?: (language: string) => string;
  /**
   * More texts to translate, with their defaults: those of a package that is not in the core catalogue,
   * e.g. `financeProgressMessages` of `@bmesh/finance`, or of the app's own cells.
   */
  catalog?: BMeshMessages;
}

const DEFAULT_REGION_BY_LANGUAGE: Readonly<Record<string, string>> = {
  en: "en-US",
  de: "de-DE",
  fr: "fr-FR",
  es: "es-ES",
  it: "it-IT",
  pt: "pt-PT",
  nl: "nl-NL",
  pl: "pl-PL",
  ru: "ru-RU",
  ja: "ja-JP",
  zh: "zh-CN",
  ar: "ar-SA",
};

/**
 * Map a bare language to a default-region BCP-47 tag; pass through already-regioned tags. Guards
 * against an empty/undefined language (e.g. i18next before `init()`) by defaulting to `"en"`, so a
 * pre-init bind yields a valid locale rather than crashing `setLocale`.
 */
export const mapLanguageToLocale = (language: string | undefined): string => {
  const lng = language && language.length > 0 ? language : "en";
  if (lng.includes("-")) return lng;
  return DEFAULT_REGION_BY_LANGUAGE[lng] ?? lng;
};

const buildKey = (key: string, opts: BindGridToI18nextOptions): string => {
  const prefixed = opts.keyPrefix ? `${opts.keyPrefix}.${key}` : key;
  return opts.namespace ? `${opts.namespace}:${prefixed}` : prefixed;
};

const isVariantRecord = (value: BMeshMessageValue): value is CldrVariantRecord =>
  typeof value === "object" && value !== null;

/**
 * Invoke i18next's `t` for a single key. Narrowed to a call the union accepts: `(key, options)`
 * returning a string. `count` selects the plural form; `defaultValue` survives when the key is
 * absent so core's English catalog default is not shadowed.
 */
const translate = (
  i18n: I18nextLike,
  key: string,
  defaultValue: string,
  count?: number,
): string => {
  const t = i18n.t as (key: string, options: { defaultValue: string; count?: number }) => string;
  return count === undefined ? t(key, { defaultValue }) : t(key, { count, defaultValue });
};

/**
 * Find one representative integer per CLDR plural category active for `locale`. Probing a small
 * range covers every category for every CLDR locale (Arabic's `many` first appears at 11, `other`
 * at 100), so the cap is generous. `other` always exists, so the returned map is never empty.
 */
const representativeCountsByCategory = (
  locale: string,
): ReadonlyMap<keyof CldrVariantRecord, number> => {
  const rules = new Intl.PluralRules(locale);
  const categories = rules.resolvedOptions()
    .pluralCategories as readonly (keyof CldrVariantRecord)[];
  const reps = new Map<keyof CldrVariantRecord, number>();
  for (let n = 0; n <= 200 && reps.size < categories.length; n += 1) {
    const category = rules.select(n) as keyof CldrVariantRecord;
    if (!reps.has(category)) reps.set(category, n);
  }
  return reps;
};

/**
 * Build a core {@link CldrVariantRecord} for a count-bearing key by resolving each CLDR category
 * through i18next at a representative count. This keeps core's `Intl.PluralRules` resolution path
 * active (instead of flattening every plural to a single string), so non-count and count consumers
 * — including non-i18next interpolation — get the right plural form. Placeholder tokens (`{rowCount}`
 * etc.) are NOT interpolated here: `count` selects the form while the token survives for core to
 * interpolate downstream.
 */
const buildVariantRecord = (
  i18n: I18nextLike,
  key: string,
  fallback: CldrVariantRecord,
  locale: string,
): CldrVariantRecord => {
  const reps = representativeCountsByCategory(locale);
  // `other` is mandatory on CldrVariantRecord; seed it so the result is always well-formed even if
  // the active locale somehow lacks an `other` category (it never does per CLDR, but be safe).
  const otherCount = reps.get("other") ?? 0;
  const record: CldrVariantRecord = {
    other: translate(i18n, key, fallback.other, otherCount),
  };
  for (const [category, count] of reps) {
    if (category === "other") continue;
    const categoryFallback = fallback[category] ?? fallback.other;
    record[category] = translate(i18n, key, categoryFallback, count);
  }
  return record;
};

/**
 * What the app gave a grid, and what was made of it: a second bind or another language must not take its
 * own translations for texts of the app.
 */
const pushedTo = new WeakMap<
  object,
  { readonly own: BMeshMessages; readonly made: BMeshMessages }
>();

const isSameText = (a: BMeshMessageValue | undefined, b: BMeshMessageValue): boolean =>
  a === b || JSON.stringify(a) === JSON.stringify(b);

/** The texts of the app. One that equals what the bridge pushed is not: an app adds a text to all others. */
const ownMessages = <TRow>(api: GridApi<TRow>): BMeshMessages => {
  const now = api.getSnapshot().messages ?? {};
  const { own = {}, made = {} } = pushedTo.get(api) ?? {};
  return Object.fromEntries(
    Object.entries(now).flatMap(([key, text]) => {
      const mine = isSameText(made[key], text) ? own[key] : text;
      return mine === undefined ? [] : [[key, mine]];
    }),
  );
};

/**
 * Resolve every catalog key through i18next and push the results + a mapped locale into the grid.
 *
 * Flat keys become flat strings. Count-bearing keys (whose core default is a variant record) become
 * a core {@link CldrVariantRecord} assembled from per-CLDR-category i18next lookups, preserving
 * core's `Intl.PluralRules` pluralization. Each lookup passes the core English default as
 * i18next's `defaultValue` so a key i18next does not have falls back to the core catalog rather
 * than to the raw key string (which `setMessages` would otherwise treat as an override and use to
 * shadow the English default). A text that the app gave the grid itself goes before that default, and a
 * key that only the app or `opts.catalog` has is translated too. `language` is the active i18next language — the `languageChanged`
 * argument when re-syncing, falling back to `i18n.language` on the initial bind.
 */
const sync = <TRow>(
  api: GridApi<TRow>,
  i18n: I18nextLike,
  opts: BindGridToI18nextOptions,
  language: string,
): void => {
  const map = opts.mapLanguageToLocale ?? mapLanguageToLocale;
  const locale = map(language);
  const own = ownMessages(api);
  const catalog: BMeshMessages = { ...defaultMessages, ...opts.catalog };
  const messages: Record<string, BMeshMessageValue> = {};
  for (const key of new Set([...Object.keys(catalog), ...Object.keys(own)])) {
    const fallback = own[key] ?? catalog[key]!;
    const i18nextKey = buildKey(key, opts);
    const isPlural = [fallback, catalog[key]].some((text) => text && isVariantRecord(text));
    messages[key] = isPlural
      ? buildVariantRecord(
          i18n,
          i18nextKey,
          isVariantRecord(fallback) ? fallback : { other: fallback },
          locale,
        )
      : translate(i18n, i18nextKey, fallback as string);
  }
  const setResult = api.setMessages(messages);
  if (!setResult.ok) throw setResult.error;
  pushedTo.set(api, { own, made: messages });
  if (opts.syncLocale !== false) {
    const localeResult = api.setLocale(locale);
    if (!localeResult.ok) throw localeResult.error;
  }
};

/**
 * Bind a grid to an i18next instance: push messages + locale now, and re-sync on every
 * `languageChanged`. Returns a dispose function that detaches the listener.
 *
 * The initial sync uses `i18n.language`; if i18next has not initialized yet it falls back to the
 * default locale (`en-US` via {@link mapLanguageToLocale}) and re-syncs once `languageChanged`
 * fires. The dispose detaches the listener via `off` when available.
 */
export const bindGridToI18next = <TRow>(
  api: GridApi<TRow>,
  i18n: I18nextLike,
  opts: BindGridToI18nextOptions = {},
): (() => void) => {
  const handler = (lng: string): void => sync(api, i18n, opts, lng);
  // `i18n.language` is undefined before init(); map "" to the default locale so the bridge does not
  // crash on a pre-init bind and instead waits for the first `languageChanged`.
  sync(api, i18n, opts, i18n.language ?? "");
  i18n.on("languageChanged", handler);
  return () => {
    i18n.off?.("languageChanged", handler);
  };
};
