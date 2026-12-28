import { invalid, ok, type AdapterResult } from "../adapter/errors";
import type { DecimalString, DimensionedAggregate } from "../aggregates/aggregates";

/**
 * Exact money and decimal helpers (master plan §7.10, INV-10, R-PRO-01, R-PRO-51).
 *
 * Money values travel as decimal strings ("-1234.50") or as BigInt minor units with a scale.
 * Nothing on this path uses `Number` arithmetic.
 */

/** Largest number of fractional digits `parseDecimal` accepts (exact to 10 dp). */
export const MAX_DECIMAL_SCALE = 10;

/** A decimal as BigInt minor units plus its scale: `{ minor: -123450n, scale: 2 }` is "-1234.50". */
export interface DecimalParts {
  readonly minor: bigint;
  readonly scale: number;
}

const DECIMAL_PATTERN = /^(-)?(\d+)(?:\.(\d+))?$/;

const pow10 = (exponent: number): bigint => 10n ** BigInt(exponent);

const isScale = (scale: number): boolean =>
  Number.isInteger(scale) && scale >= 0 && scale <= MAX_DECIMAL_SCALE;

/**
 * A decimal string as minor units, by the rules of `parseDecimal`; undefined for anything else. The grid
 * asks this one: only an app reads why a text is no decimal.
 */
export const readDecimal = (input: unknown): DecimalParts | undefined => {
  const match = typeof input === "string" ? DECIMAL_PATTERN.exec(input.trim()) : null;
  if (!match) return undefined;
  const [, sign, whole = "", fraction = ""] = match;
  if (fraction.length > MAX_DECIMAL_SCALE) return undefined;
  const magnitude = BigInt(whole + fraction);
  return { minor: sign ? -magnitude : magnitude, scale: fraction.length };
};

/**
 * Parses a decimal string into BigInt minor units (master plan §7.10, INV-10). The input must be a
 * string of the form `-?digits(.digits)?` with at most 10 fractional digits; surrounding
 * whitespace is ignored. JS numbers ("floats"), exponent notation, separators and other garbage
 * return a `validation` error. With `scale`, the result is rescaled to exactly that many digits;
 * more input digits than `scale` is an error (never a silent rounding).
 */
export function parseDecimal(input: unknown, scale?: number): AdapterResult<DecimalParts> {
  if (typeof input !== "string") {
    return invalid(
      `Expected a decimal string, got ${typeof input === "number" ? "a JS number (floats are not exact)" : typeof input}.`,
    );
  }
  if (scale !== undefined && !isScale(scale)) {
    return invalid(`Scale must be an integer from 0 to ${MAX_DECIMAL_SCALE}.`);
  }
  const parts = readDecimal(input);
  if (!parts) {
    return invalid(
      DECIMAL_PATTERN.test(input.trim())
        ? `"${input}" has more than ${MAX_DECIMAL_SCALE} decimal places.`
        : `"${input}" is not a decimal string.`,
    );
  }
  if (scale === undefined) return ok(parts);
  if (parts.scale > scale) return invalid(`"${input}" has more than ${scale} decimal places.`);
  return ok({ minor: rescaleMinor(parts.minor, parts.scale, scale), scale });
}

const AMOUNT_PATTERN = /^([+-]?)(\d*)\.?(\d*)(?:e([+-]?\d{1,3}))?$/i;

/**
 * An amount of a row, read exactly; undefined when that is not possible. More forms than `parseDecimal`:
 * a JS number by its shortest text, an exponent ("1e3"), a plus, U+2212, and any number of decimals.
 */
export const readAmount = (value: unknown): DecimalParts | undefined => {
  const isText =
    typeof value === "string" || typeof value === "number" || typeof value === "bigint";
  const [, sign, whole = "", fraction = "", exponent = "0"] =
    AMOUNT_PATTERN.exec(isText ? String(value).trim().replace("\u2212", "-") : "") ?? [];
  const digits = whole + fraction;
  if (!digits) return undefined;
  const scale = fraction.length - Number(exponent);
  const minor = BigInt(sign === "-" ? `-${digits}` : digits) * pow10(Math.max(0, -scale));
  return { minor, scale: Math.max(0, scale) };
};

/** Formats BigInt minor units as a plain decimal string with an ASCII minus (master plan §7.10). */
export function formatDecimal(minor: bigint, scale: number): DecimalString {
  const negative = minor < 0n;
  const digits = (negative ? -minor : minor).toString().padStart(scale + 1, "0");
  const whole = digits.slice(0, digits.length - scale);
  const text = scale > 0 ? `${whole}.${digits.slice(digits.length - scale)}` : whole;
  return (negative ? `-${text}` : text) as DecimalString;
}

/**
 * Rescales minor units. Widening pads with zeros; narrowing rounds half away from zero.
 * Exact BigInt arithmetic throughout.
 */
export function rescaleMinor(minor: bigint, from: number, to: number): bigint {
  if (to >= from) return minor * pow10(to - from);
  const divisor = pow10(from - to);
  const quotient = minor / divisor;
  const remainder = minor % divisor;
  const twice = (remainder < 0n ? -remainder : remainder) * 2n;
  if (twice >= divisor) return minor < 0n ? quotient - 1n : quotient + 1n;
  return quotient;
}

const currencyScales = /* @__PURE__ */ new Map<string, number>();

/**
 * Minor-unit scale of a currency (GBP 2, JPY 0, TND 3), as `Intl` knows it; 2 for what is no currency
 * code. `overrides` takes precedence (master plan §7.10).
 */
export function currencyScale(code: string, overrides?: Readonly<Record<string, number>>): number {
  const currency = code.toUpperCase();
  let scale = overrides?.[currency] ?? overrides?.[code] ?? currencyScales.get(currency);
  if (scale === undefined) {
    try {
      const format = new Intl.NumberFormat("en", { style: "currency", currency });
      scale = format.resolvedOptions().maximumFractionDigits!;
    } catch {
      scale = 2;
    }
    currencyScales.set(currency, scale);
  }
  return scale;
}

/** U+2013 EN DASH: the display of an empty money value (R-PRO-01). */
export const EMPTY_MONEY = "\u2013";
/** U+2212 MINUS SIGN used for negative money (R-PRO-01). */
export const MONEY_MINUS = "\u2212";

export interface FormatMoneyOptions {
  /** ISO currency code; selects the display scale (JPY 0, GBP 2, …). */
  readonly currency: string;
  /** BCP 47 locale for the grouping and decimal separators (default "en-GB"). */
  readonly locale?: string;
  /** Overrides the currency's scale. */
  readonly scale?: number;
  /** Currency scale overrides passed to `currencyScale`. */
  readonly scales?: Readonly<Record<string, number>>;
}

interface LocaleFormat {
  readonly integer: Intl.NumberFormat;
  readonly decimal: string;
  /** 0 to 9: Arabic and Persian have their own. */
  readonly digits: readonly string[];
}
const separatorCache = /* @__PURE__ */ new Map<string, LocaleFormat>();

const localeFormat = (locale: string): LocaleFormat => {
  let entry = separatorCache.get(locale);
  if (!entry) {
    const decimal =
      new Intl.NumberFormat(locale).formatToParts(1.5).find((part) => part.type === "decimal")
        ?.value ?? ".";
    const integer = new Intl.NumberFormat(locale, { useGrouping: true, maximumFractionDigits: 0 });
    entry = { integer, decimal, digits: Array.from("0123456789", (d) => integer.format(+d)) };
    separatorCache.set(locale, entry);
  }
  return entry;
};

/**
 * Formats a decimal-string money value for display (master plan §7.10, R-PRO-01): the currency's
 * scale (GBP/EUR/USD 2, JPY 0), locale thousands separators, U+2212 for negatives and `–` (U+2013)
 * for null, undefined or "". Extra input digits round half away from zero, exactly. A value that is
 * not a decimal string is returned unchanged.
 */
export function formatMoney(
  value: DecimalString | string | null | undefined,
  options: FormatMoneyOptions,
): string {
  if (value == null || value.trim() === "") return EMPTY_MONEY;
  const parts = readDecimal(value);
  if (!parts) return value;
  const scale = options.scale ?? currencyScale(options.currency, options.scales);
  const minor = rescaleMinor(parts.minor, parts.scale, scale);
  return formatMinor(minor, scale, options.locale);
}

/**
 * @internal What `Intl` wrote of `amount`, with U+2212 for its minus: the one sign of money. The first hyphen
 * of a negative amount is that sign; the name of a currency may have one of its own.
 */
export const withMoneyMinus = (text: string, amount: unknown): string =>
  text.includes("-") && 1 / Number(amount) < 0 ? text.replace("-", MONEY_MINUS) : text;

/**
 * @internal The shown text of an amount, as a file or the clipboard gets it: with a hyphen for U+2212,
 * since a sheet reads no other minus.
 */
export const withSheetMinus = (text: string, type: string): string =>
  type === "number" || type === "currency" ? text.replace(MONEY_MINUS, "-") : text;

/** Minor units with the separators of a locale, all `scale` decimals, and U+2212. */
export const formatMinor = (minor: bigint, scale: number, locale = "en-GB"): string => {
  const negative = minor < 0n;
  const digits = (negative ? -minor : minor).toString().padStart(scale + 1, "0");
  const { integer, decimal, digits: own } = localeFormat(locale);
  const whole = integer.format(BigInt(digits.slice(0, digits.length - scale)));
  const fraction = Array.from(digits.slice(digits.length - scale), (d) => own[+d]);
  const text = scale > 0 ? `${whole}${decimal}${fraction.join("")}` : whole;
  return negative ? `${MONEY_MINUS}${text}` : text;
};

/** One per-dimension sum (master plan §7.10). */
export interface DimensionSum extends DimensionedAggregate {
  readonly value: DecimalString;
  readonly count: number;
}

export interface SumByDimensionOptions<TRow> {
  /** Decimal-string value of a row; null, undefined or "" rows are skipped. */
  readonly value: (row: TRow) => string | null | undefined;
  /** Dimension of a row, e.g. its currency; an array for several dimensions (OD-3 B). */
  readonly by: (row: TRow) => string | null | undefined | readonly (string | null | undefined)[];
}

const normalizeDimension = (value: string | null | undefined): string | null =>
  value == null || value === "" ? null : value;

/** Orders dimension tuples by code unit, null last at every position. */
export const compareDimensions = (
  left: readonly (string | null)[],
  right: readonly (string | null)[],
): number => {
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index++) {
    const a = left[index] ?? null;
    const b = right[index] ?? null;
    if (a === b) continue;
    if (a === null) return 1;
    if (b === null) return -1;
    return a < b ? -1 : 1;
  }
  return 0;
};

/** Accumulates exact decimal sums; the result scale is the largest input scale. */
export class DecimalAccumulator {
  #minor = 0n;
  #scale = 0;
  #count = 0;

  /** Adds parsed parts. */
  add(parts: DecimalParts): void {
    if (parts.scale > this.#scale) {
      this.#minor = rescaleMinor(this.#minor, this.#scale, parts.scale);
      this.#scale = parts.scale;
    }
    this.#minor += rescaleMinor(parts.minor, parts.scale, this.#scale);
    this.#count++;
  }

  get count(): number {
    return this.#count;
  }

  get parts(): DecimalParts {
    return { minor: this.#minor, scale: this.#scale };
  }

  /** The exact sum as a decimal string. */
  value(): DecimalString {
    return formatDecimal(this.#minor, this.#scale);
  }
}

/**
 * Exact BigInt sums per dimension value (master plan §7.10, R-PRO-51, E-117, E-121). Rows whose
 * value is null, undefined or "" are skipped. Results are sorted by dimension (null last); each
 * sum is at the largest scale seen in its dimension.
 *
 * @throws RangeError when a value is not a decimal string (use `parseDecimal` to pre-validate).
 */
export function sumByDimension<TRow>(
  rows: Iterable<TRow>,
  options: SumByDimensionOptions<TRow>,
): readonly DimensionSum[] {
  const buckets = new Map<string, { dims: (string | null)[]; acc: DecimalAccumulator }>();
  let multi = false;
  for (const row of rows) {
    const raw = options.value(row);
    if (raw == null || raw === "") continue;
    const parsed = parseDecimal(raw);
    if (!parsed.ok) throw new RangeError(parsed.error.message);
    const dimension = options.by(row);
    let dims: (string | null)[];
    if (Array.isArray(dimension)) {
      multi = true;
      dims = (dimension as readonly (string | null | undefined)[]).map(normalizeDimension);
    } else {
      dims = [normalizeDimension(dimension as string | null | undefined)];
    }
    const key = JSON.stringify(dims);
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { dims, acc: new DecimalAccumulator() };
      buckets.set(key, bucket);
    }
    bucket.acc.add(parsed.value);
  }
  return [...buckets.values()]
    .sort((a, b) => compareDimensions(a.dims, b.dims))
    .map(({ dims, acc }) => ({
      dimension: dims[0] ?? null,
      ...(multi && { dimensions: dims }),
      value: acc.value(),
      count: acc.count,
    }));
}

export interface SplitMoneyOptions {
  /** Currency whose scale the lines use (JPY 0, GBP 2, …). */
  readonly currency?: string;
  /** Explicit scale; wins over `currency`. Default: the amount's own scale. */
  readonly scale?: number;
}

/**
 * Splits an amount into `parts` lines by integer division in minor units; the remainder goes on the
 * last line, so the lines always sum exactly to the amount (R-PRO-51, P-DATA-M2).
 * `splitMoney("100.00", 3)` → `["33.33", "33.33", "33.34"]`.
 */
export function splitMoney(
  amount: string,
  parts: number,
  options: SplitMoneyOptions = {},
): AdapterResult<readonly DecimalString[]> {
  if (!Number.isInteger(parts) || parts < 1) {
    return invalid("Split count must be a positive integer.");
  }
  const scale =
    options.scale ?? (options.currency !== undefined ? currencyScale(options.currency) : undefined);
  const parsed = parseDecimal(amount, scale);
  if (!parsed.ok) return parsed;
  const { minor, scale: lineScale } = parsed.value;
  const share = minor / BigInt(parts);
  const last = minor - share * BigInt(parts - 1);
  return ok(
    Array.from({ length: parts }, (_, index) =>
      formatDecimal(index === parts - 1 ? last : share, lineScale),
    ),
  );
}
