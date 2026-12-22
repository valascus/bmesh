import {
  defaultMessages,
  type BMeshMessageKey,
  type BMeshMessages,
  type BMeshMessageValue,
  type CldrVariantRecord,
} from "./messages";

const pluralRulesCache = /* @__PURE__ */ new Map<string, Intl.PluralRules>();

const getPluralRules = (locale: string): Intl.PluralRules => {
  let rules = pluralRulesCache.get(locale);
  if (!rules) {
    rules = new Intl.PluralRules(locale);
    pluralRulesCache.set(locale, rules);
  }
  return rules;
};

const isVariantRecord = (value: BMeshMessageValue): value is CldrVariantRecord =>
  // `typeof null === "object"`, so the null guard prevents a null catalog value (e.g. from a
  // loosely-typed JSON catalog) from being treated as a variant record and throwing on `.other`.
  typeof value === "object" && value !== null;

const selectVariant = (
  record: CldrVariantRecord,
  locale: string,
  count: number | undefined,
): string | undefined => {
  if (count === undefined) return record.other;
  const category = getPluralRules(locale).select(count) as keyof CldrVariantRecord;
  // A malformed record may omit even `other`; return undefined so the caller can fall back.
  return record[category] ?? record.other;
};

/**
 * Resolve a catalog message to a flat string. A variant record is resolved by the CLDR plural
 * category of `count` via Intl.PluralRules (missing category falls back to `other`). When the key
 * is absent from `messages`, the core `defaultMessages` value is used. Interpolation of
 * placeholder tokens (`{rowCount}` etc.) remains the caller's responsibility.
 */
export const resolveMessage = (
  messages: BMeshMessages,
  key: BMeshMessageKey,
  locale: string,
  count?: number,
): string => {
  const value: BMeshMessageValue = messages[key] ?? defaultMessages[key];
  if (!isVariantRecord(value)) return value;
  // A malformed override record (missing the matched category and `other`) resolves to undefined;
  // fall back to the catalog default so callers always receive a string.
  const resolved = selectVariant(value, locale, count);
  if (resolved !== undefined) return resolved;
  const fallback: BMeshMessageValue = defaultMessages[key];
  if (!isVariantRecord(fallback)) return fallback;
  return selectVariant(fallback, locale, count) ?? "";
};

export type MessageParams = Readonly<Record<string, string | number>>;

/**
 * Resolve a catalog message and fill its `{name}` placeholders. A variant record is picked by the
 * CLDR plural category of `count`; when `count` is omitted a numeric `params.count` is used.
 * Placeholders with no matching param are left verbatim.
 */
export const formatMessage = (
  messages: BMeshMessages | undefined,
  key: BMeshMessageKey,
  locale: string,
  params: MessageParams = {},
  count?: number,
): string => {
  const plural = count ?? (typeof params.count === "number" ? params.count : undefined);
  const text = resolveMessage(messages ?? {}, key, locale, plural);
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => {
    const value = params[name];
    return value === undefined ? whole : String(value);
  });
};
