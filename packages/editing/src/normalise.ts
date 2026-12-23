import { formatDecimal, parseDecimal } from "@bmesh/core";
import { localeInfo } from "./locale";
import type { PasteColumn } from "./types";

/** Default cap, in characters, for one text cell (R-NFR-12). */
export const DEFAULT_MAX_CELL_CHARS = 200;

export type NormaliseFailure = "invalid-number" | "invalid-date" | "unknown-option" | "too-long";

/** `value: null` is an empty cell. A failure never carries a value (the field is cleared, the error reported). */
export type NormaliseResult =
  | { readonly ok: true; readonly value: string | null }
  | { readonly ok: false; readonly code: NormaliseFailure };

export interface NormaliseContext {
  /** BCP 47 locale: decimal and grouping separators, and the day/month order of `a/b/yyyy`. Default "en-GB". */
  readonly locale?: string;
  /** Text cap; non-text cells longer than this are refused. Default 200. */
  readonly maxCellChars?: number;
}

const EMPTY_OK: NormaliseResult = { ok: true, value: null };
const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Text: trimmed, capped at `maxChars` (never splitting a surrogate pair); empty is null. */
export const normaliseText = (
  text: string,
  maxChars: number = DEFAULT_MAX_CELL_CHARS,
): NormaliseResult => {
  const trimmed = text.trim();
  if (trimmed === "") return EMPTY_OK;
  const cap = Math.max(0, Math.floor(maxChars));
  if (trimmed.length <= cap) return { ok: true, value: trimmed };
  let end = cap;
  const last = trimmed.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return { ok: true, value: trimmed.slice(0, end) };
};

/** Options: matched case-insensitively; the canonical option label is returned. Unknown is a failure. */
export const normaliseOption = (text: string, options: readonly string[]): NormaliseResult => {
  const wanted = text.trim().toLowerCase();
  if (wanted === "") return EMPTY_OK;
  const match = options.find((option) => option.trim().toLowerCase() === wanted);
  return match === undefined ? { ok: false, code: "unknown-option" } : { ok: true, value: match };
};

let lastPattern: { readonly key: string; readonly pattern: RegExp } | undefined;
/** The digits before the decimal separator. The last one is kept: a paste asks for the same one per cell. */
const wholePattern = (group: string, [last, other]: readonly [number, number]): RegExp => {
  const key = `${group}${last},${other}`;
  if (lastPattern?.key !== key) {
    const separator = escapeRegExp(group);
    const grouped = `\\d{1,${other}}(?:${separator}\\d{${other}})*${separator}\\d{${last}}`;
    lastPattern = { key, pattern: new RegExp(`^(?:\\d+|${grouped})$`) };
  }
  return lastPattern.pattern;
};

const FAIL_NUMBER: NormaliseResult = { ok: false, code: "invalid-number" };
const SPACES = /[\u00a0\u2007\u2009\u202f]/g;

/**
 * Money and numbers to an exact decimal string (INV-10): `(1,234.50)`, a leading `-` and U+2212 are
 * negative; currency symbols are ignored; grouping and decimal separators follow `locale`
 * ("1.234,50" is 1234.50 in de-DE and invalid in en-GB); grouping must be well formed (groups of
 * three, or as the locale does it: "12,34,567.00" in en-IN). The digits are never routed through a float; empty is null (clearing a money cell sends null).
 */
export const normaliseNumber = (text: string, locale: string = "en-GB"): NormaliseResult => {
  const info = localeInfo(locale);
  let body = text
    .replace(SPACES, " ")
    .replace(/\p{Sc}/gu, "")
    .trim();
  if (body === "") return text.trim() === "" ? EMPTY_OK : FAIL_NUMBER;

  let negative = false;
  const wrapped = /^\(([\s\S]*)\)$/.exec(body);
  if (wrapped) {
    negative = true;
    body = (wrapped[1] ?? "").trim();
  }
  const sign = /^([-\u2212+])\s*/.exec(body);
  if (sign) {
    if (sign[1] !== "+") negative = true;
    body = body.slice(sign[0].length);
  }

  // Whitespace and apostrophe groupings (fr, de-CH) are interchangeable spellings of one separator.
  let group = info.group;
  if (/^\s$/.test(group)) {
    group = " ";
  } else if (group === "\u2019" || group === "'") {
    group = "'";
    body = body.replace(/\u2019/g, "'");
  }

  const pieces = body.split(info.decimal);
  if (pieces.length > 2) return FAIL_NUMBER;
  const whole = pieces[0] ?? "";
  const fraction = pieces[1] ?? "";
  if (whole !== "" && !wholePattern(group, info.sizes).test(whole)) return FAIL_NUMBER;
  if (!/^\d*$/.test(fraction) || (whole === "" && fraction === "")) return FAIL_NUMBER;

  const digits = whole.split(group).join("");
  const canonical = `${negative ? "-" : ""}${digits === "" ? "0" : digits}${fraction ? `.${fraction}` : ""}`;
  const parsed = parseDecimal(canonical); // refuses more than 10 decimals
  if (!parsed.ok) return FAIL_NUMBER;
  return { ok: true, value: formatDecimal(parsed.value.minor, parsed.value.scale) };
};

const FAIL_DATE: NormaliseResult = { ok: false, code: "invalid-date" };

const daysInMonth = (year: number, month: number): number => {
  if (month === 2) return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28;
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
};

const pad = (value: number, width: number): string => String(value).padStart(width, "0");

const isoDate = (year: number, month: number, day: number): NormaliseResult => {
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) {
    return FAIL_DATE;
  }
  return { ok: true, value: `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}` };
};

/**
 * Dates to a timezone-free `yyyy-mm-dd` string, built from the digits (no `Date`, so no zone shift).
 * Accepts ISO (`2026-04-03`, `2026/04/03`), `dd.mm.yyyy` (always day first) and `a/b/yyyy` or
 * `a-b-yyyy`, where the order of a and b follows the locale (`03/04/2026` is 3 April in en-GB and
 * 4 March in en-US). Impossible dates (31/02) are failures.
 */
export const normaliseDate = (text: string, locale: string = "en-GB"): NormaliseResult => {
  const trimmed = text.trim();
  if (trimmed === "") return EMPTY_OK;
  const iso = /^(\d{4})([-/])(\d{1,2})\2(\d{1,2})$/.exec(trimmed);
  if (iso) return isoDate(Number(iso[1]), Number(iso[3]), Number(iso[4]));
  const local = /^(\d{1,2})([/.-])(\d{1,2})\2(\d{4})$/.exec(trimmed);
  if (!local) return FAIL_DATE;
  const first = Number(local[1]);
  const second = Number(local[3]);
  const year = Number(local[4]);
  const monthFirst = local[2] !== "." && localeInfo(locale).monthFirst;
  return monthFirst ? isoDate(year, first, second) : isoDate(year, second, first);
};

/** Normalises one pasted cell by its column kind. */
export const normaliseCell = (
  column: Pick<PasteColumn, "kind" | "options">,
  text: string,
  context: NormaliseContext = {},
): NormaliseResult => {
  const locale = context.locale ?? "en-GB";
  const maxChars = context.maxCellChars ?? DEFAULT_MAX_CELL_CHARS;
  if (column.kind === "text") return normaliseText(text, maxChars);
  if (text.length > maxChars) return { ok: false, code: "too-long" };
  switch (column.kind) {
    case "select":
      return normaliseOption(text, column.options ?? []);
    case "money":
    case "number":
      return normaliseNumber(text, locale);
    case "date":
      return normaliseDate(text, locale);
  }
};
