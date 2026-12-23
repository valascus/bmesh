import {
  defaultMessages,
  gridMessages,
  totalsMessages,
  selectionMessages,
  shellMessages,
  type BMeshMessageKey,
  type BMeshMessages,
  type BMeshMessageValue,
  type CldrVariantRecord,
  type GridMessageKey,
  type TotalsMessageKey,
  type SelectionMessageKey,
  type ShellMessageKey,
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

/** @internal Resolves the messages of one part: a page bundles only the texts of the parts it uses. */
export const resolverOf =
  <K extends string>(defaults: Readonly<Record<K, BMeshMessageValue>>) =>
  (messages: BMeshMessages, key: K, locale: string, count?: number): string => {
    const value = messages[key] ?? defaults[key];
    if (!isVariantRecord(value)) return value;
    // A malformed override record (missing the matched category and `other`) resolves to undefined;
    // fall back to the catalog default so callers always receive a string.
    const resolved = selectVariant(value, locale, count);
    if (resolved !== undefined) return resolved;
    const fallback = defaults[key];
    if (!isVariantRecord(fallback)) return fallback;
    return selectVariant(fallback, locale, count) ?? "";
  };

/**
 * Resolve a catalog message to a flat string. A variant record is resolved by the CLDR plural
 * category of `count` via Intl.PluralRules (missing category falls back to `other`). When the key
 * is absent from `messages`, the core `defaultMessages` value is used. Interpolation of
 * placeholder tokens (`{rowCount}` etc.) remains the caller's responsibility.
 */
export const resolveMessage = /* @__PURE__ */ resolverOf<BMeshMessageKey>(defaultMessages);
/** @internal {@link resolveMessage} for the messages of the grid itself: bundles only those. */
export const resolveGridMessage = /* @__PURE__ */ resolverOf<GridMessageKey>(gridMessages);

export type MessageParams = Readonly<Record<string, string | number>>;

const formatterOf =
  <K extends string>(resolve: ReturnType<typeof resolverOf<K>>) =>
  (
    messages: BMeshMessages | undefined,
    key: K,
    locale: string,
    params: MessageParams = {},
    count?: number,
  ): string => {
    const plural = count ?? (typeof params.count === "number" ? params.count : undefined);
    const text = resolve(messages ?? {}, key, locale, plural);
    return text.replace(/\{(\w+)\}/g, (whole, name: string) => {
      const value = params[name];
      return value === undefined ? whole : String(value);
    });
  };

/**
 * Resolve a catalog message and fill its `{name}` placeholders. A variant record is picked by the
 * CLDR plural category of `count`; when `count` is omitted a numeric `params.count` is used.
 * Placeholders with no matching param are left verbatim.
 */
export const formatMessage = /* @__PURE__ */ formatterOf(resolveMessage);
/** @internal {@link formatMessage} for the messages of the grid itself: bundles only those. */
export const formatGridMessage = /* @__PURE__ */ formatterOf(resolveGridMessage);
/** @internal {@link formatMessage} for the grid with its menus, filters and toolbars: not the editors. */
export const formatShellMessage = /* @__PURE__ */ formatterOf(
  /* @__PURE__ */ resolverOf<ShellMessageKey>(shellMessages),
);
/** @internal {@link formatMessage} for the messages of the totals row: bundles only those. */
export const formatTotalsMessage = /* @__PURE__ */ formatterOf(
  /* @__PURE__ */ resolverOf<TotalsMessageKey>(totalsMessages),
);
/** @internal {@link formatMessage} for the messages of the checkbox column: bundles only those. */
export const formatSelectionMessage = /* @__PURE__ */ formatterOf(
  /* @__PURE__ */ resolverOf<SelectionMessageKey>(selectionMessages),
);
