import {
  defaultMessages,
  type HBFSGridMessageKey,
  type HBFSGridMessages,
  type HBFSGridMessageValue,
  type CldrVariantRecord,
} from "./messages";

const pluralRulesCache = new Map<string, Intl.PluralRules>();

const getPluralRules = (locale: string): Intl.PluralRules => {
  let rules = pluralRulesCache.get(locale);
  if (!rules) {
    rules = new Intl.PluralRules(locale);
    pluralRulesCache.set(locale, rules);
  }
  return rules;
};

const isVariantRecord = (value: HBFSGridMessageValue): value is CldrVariantRecord =>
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
  messages: HBFSGridMessages,
  key: HBFSGridMessageKey,
  locale: string,
  count?: number,
): string => {
  const value: HBFSGridMessageValue = messages[key] ?? defaultMessages[key];
  if (!isVariantRecord(value)) return value;
  // A malformed override record (missing the matched category and `other`) resolves to undefined;
  // fall back to the catalog default so callers always receive a string.
  const resolved = selectVariant(value, locale, count);
  if (resolved !== undefined) return resolved;
  const fallback: HBFSGridMessageValue = defaultMessages[key];
  if (!isVariantRecord(fallback)) return fallback;
  return selectVariant(fallback, locale, count) ?? "";
};
