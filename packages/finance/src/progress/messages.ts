import type { BMeshMessages, BMeshMessageValue, CldrVariantRecord } from "@bmesh/core";

/**
 * Message catalog for the finance progress primitives (R-NFR-04, ADR-0012).
 *
 * Values are flat strings or CLDR variant records, the same shape as the `@bmesh/core` catalog, so
 * an app can merge `financeProgressMessages` into the grid's `messages` (and hand the same object,
 * plus the grid locale, to these components). Interpolation uses `{name}` placeholders.
 *
 * They stay here and not in `defaultMessages` of `@bmesh/core`: every grid that reads words carries that
 * catalogue, and only a page with these cells should pay for these. The keys are the contract: an app's
 * `messages` and translations name them, and `bindGridToI18next` takes this object as its `catalog`. The
 * catalogue test of core checks that each key that the cells ask for is here.
 */
export const financeProgressMessages = {
  // Match caption (Items-in-period cell).
  "finance.match.matched": "{percent}% matched",
  "finance.match.matchedAlmostAll": ">99% matched",
  "finance.match.untagged": { one: "{count} untagged", other: "{count} untagged" },
  "finance.match.tagged": { one: "{count} tagged", other: "{count} tagged" },
  "finance.caption.separator": " · ",
  "finance.match.state.preparing": "Preparing…",
  "finance.match.state.failed": "Couldn’t be prepared",
  "finance.match.state.missing": "Not prepared",
  "finance.match.state.noCheckpoint": "No period-end checkpoint",
  "finance.match.empty": "No items in the period",

  // Sign-off caption.
  "finance.signOff.none": "No sign-off workflow",
  "finance.signOff.returned": "Returned to preparer",
  "finance.signOff.overdue": "Overdue",
  "finance.signOff.notStarted": "Not started",
  "finance.signOff.step": "Step {step} of {count}",
  "finance.signOff.stepNext": "Step {step} of {count} · {next}",

  // Due column.
  "finance.due.overdue": "Overdue · {date}",
  "finance.due.none": "–",

  // Money and variances.
  "finance.money.none": "–",
  "finance.variance.none": "—",

  // Value cells (status, delta, confidence accessible names).
  "finance.value.none": "No value",
  "finance.delta.up": "Up {text}",
  "finance.delta.down": "Down {text}",
  "finance.delta.none": "No change {text}",
  "finance.confidence.unknown": "Unknown confidence",
  "finance.confidence.label": "Confidence {percent}%",

  // Legends (distinct accessible names, R-PRO-48).
  "finance.legend.matchBar": "Key to the match bar",
  "finance.legend.signOffSteps": "Key to the sign-off steps",
  "finance.legend.autoMatched": "Auto-matched",
  "finance.legend.manuallyMatched": "Manually matched",
  "finance.legend.tagged": "Tagged",
  "finance.legend.untagged": "Untagged",
  "finance.legend.signed": "Signed",
  "finance.legend.awaiting": "Awaiting",
  "finance.legend.notReached": "Not reached",
} as const satisfies Record<string, BMeshMessageValue>;

export type FinanceMessageKey = keyof typeof financeProgressMessages;

export const FINANCE_PROGRESS_MESSAGE_KEYS = Object.keys(
  financeProgressMessages,
) as readonly FinanceMessageKey[];

/** Shared by every helper and component here: a (partial) catalog override plus the locale. */
export interface FinanceI18nOptions {
  /** The grid's `messages` map (or any subset); missing keys fall back to `financeProgressMessages`. */
  readonly messages?: BMeshMessages;
  /** BCP 47 locale for plural selection and number formatting. Default `"en"`. */
  readonly locale?: string;
}

export const DEFAULT_FINANCE_LOCALE = "en";

const pluralRulesCache = new Map<string, Intl.PluralRules>();
const numberFormatCache = new Map<string, Intl.NumberFormat>();

const pluralRules = (locale: string): Intl.PluralRules => {
  let rules = pluralRulesCache.get(locale);
  if (!rules) {
    rules = new Intl.PluralRules(locale);
    pluralRulesCache.set(locale, rules);
  }
  return rules;
};

/** Locale-formatted integer (digit grouping), cached per locale. */
export const formatFinanceNumber = (
  value: number,
  locale: string = DEFAULT_FINANCE_LOCALE,
): string => {
  let format = numberFormatCache.get(locale);
  if (!format) {
    format = new Intl.NumberFormat(locale);
    numberFormatCache.set(locale, format);
  }
  return format.format(value);
};

const isVariantRecord = (value: BMeshMessageValue): value is CldrVariantRecord =>
  typeof value === "object" && value !== null;

const interpolate = (template: string, params: Readonly<Record<string, string>>): string =>
  template.replace(/\{(\w+)\}/g, (token, name: string) => params[name] ?? token);

/**
 * Resolve a finance message: the override map first, then the finance default; a variant record is
 * resolved by the CLDR plural category of `count` (missing category falls back to `other`).
 */
export const resolveFinanceMessage = (
  key: FinanceMessageKey,
  options: FinanceI18nOptions = {},
  params: Readonly<Record<string, string>> = {},
  count?: number,
): string => {
  const locale = options.locale ?? DEFAULT_FINANCE_LOCALE;
  const pick = (value: BMeshMessageValue): string | undefined => {
    if (!isVariantRecord(value)) return value;
    if (count === undefined) return value.other;
    const category = pluralRules(locale).select(count) as keyof CldrVariantRecord;
    return value[category] ?? value.other;
  };
  const override = options.messages?.[key];
  const resolved =
    (override === undefined ? undefined : pick(override)) ??
    pick(financeProgressMessages[key]) ??
    "";
  return interpolate(resolved, params);
};
