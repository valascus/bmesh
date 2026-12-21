export interface LocaleInfo {
  /** Decimal separator, for example "." (en) or "," (de). */
  readonly decimal: string;
  /** Grouping separator ("," en, "." de, U+202F fr), or "" when the locale has none. */
  readonly group: string;
  /** true when the locale writes the month before the day (en-US). */
  readonly monthFirst: boolean;
}

const FALLBACK: LocaleInfo = { decimal: ".", group: ",", monthFirst: false };
const cache = new Map<string, LocaleInfo>();

const compute = (locale: string): LocaleInfo => {
  const numberParts = new Intl.NumberFormat(locale).formatToParts(1234567.5);
  const decimal = numberParts.find((part) => part.type === "decimal")?.value ?? ".";
  const group = numberParts.find((part) => part.type === "group")?.value ?? "";
  const dateParts = new Intl.DateTimeFormat(locale, {
    timeZone: "UTC",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(Date.UTC(2026, 2, 4));
  const month = dateParts.findIndex((part) => part.type === "month");
  const day = dateParts.findIndex((part) => part.type === "day");
  return { decimal, group, monthFirst: month >= 0 && day >= 0 && month < day };
};

/** Separators and date order of a BCP 47 locale. Never throws: an invalid locale falls back to en-GB conventions. */
export const localeInfo = (locale: string): LocaleInfo => {
  const cached = cache.get(locale);
  if (cached) return cached;
  let info = FALLBACK;
  try {
    info = compute(locale);
  } catch {
    info = FALLBACK;
  }
  if (cache.size < 64) cache.set(locale, info);
  return info;
};
