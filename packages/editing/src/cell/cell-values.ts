/**
 * What a cell editor does with a value, per kind: the text it starts with, how typed text becomes an
 * exact value, when two values are the same, and how a value that is not saved yet is shown. Money
 * and numbers stay decimal strings and dates stay `yyyy-mm-dd` strings: nothing here does arithmetic
 * on a float or builds a `Date` (INV-10).
 */
import {
  currencyScale,
  defaultFormatValue,
  parseDecimal,
  rescaleMinor,
  type BMeshMessages,
  type NormalizedColumn,
} from "@bmesh/core";
import { localeInfo } from "../locale";
import { editingMessage } from "../messages";
import { normaliseDate, normaliseNumber, normaliseText } from "../normalise";
import { decimalPlaces, maxLength } from "../validators";

export type CellEditorKind = "text" | "money" | "number" | "date" | "select";

export interface CellEditorOption {
  readonly value: unknown;
  readonly label: string;
}

/** What a list of options reports: the option itself, because two options may share a label. */
export class PickedOption {
  constructor(
    readonly value: unknown,
    readonly label: string,
  ) {}
}

/** The text of a value that is not saved, as the user entered it. */
export const draftText = (draft: unknown): string =>
  draft instanceof PickedOption ? draft.label : String(draft ?? "");

/** How one column is edited. Everything is optional: the default comes from the schema column. */
export interface CellEditorSpec<TRow> {
  /** Default by column type: string → text, currency → money, number, date, enum and boolean → select. */
  readonly kind?: CellEditorKind;
  /** `select`: the choices. Default: the values of an enum column, with their labels. */
  readonly options?: readonly CellEditorOption[];
  /** `money`: the currency of the row; it sets the number of decimals. Default: the column's. */
  readonly currency?: (row: TRow) => string | undefined;
  /** `text`: the longest text allowed. */
  readonly maxLength?: number;
  /**
   * `text`: an editor with several lines; Shift+Enter starts a new one. Without it a text that has a
   * line break already cannot be edited, because a one-line field would remove the break.
   */
  readonly multiline?: boolean;
  /** The cell must not be left empty. Default false: an empty cell is saved as `null`. */
  readonly required?: boolean;
}

export interface TextContext {
  readonly locale: string;
  readonly messages: BMeshMessages;
}

export type ParsedCell =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly message: string };

/** A column with its editing rules resolved. */
export interface CellEditor<TRow> {
  readonly kind: CellEditorKind;
  readonly options: readonly CellEditorOption[];
  readonly required: boolean;
  readonly multiline: boolean;
  /** False for a value this kind cannot edit without losing part of it (a date with a time). */
  accepts(value: unknown): boolean;
  /** The text the editor starts with, in the user's locale. */
  seed(value: unknown, ctx: TextContext): string;
  /** Typed text, or a value that a custom editor set. */
  parse(draft: unknown, row: TRow, ctx: TextContext): ParsedCell;
  same(a: unknown, b: unknown): boolean;
  format(value: unknown, row: TRow, ctx: TextContext): string;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const NO_OPTIONS: readonly CellEditorOption[] = [];

const isEmpty = (value: unknown): boolean => value === null || value === undefined || value === "";

/** Equal as values: exact, or structurally for plain data. */
export const sameValue = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (a instanceof Date || b instanceof Date) {
    return a instanceof Date && b instanceof Date && a.getTime() === b.getTime();
  }
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every((key) => key in right && sameValue(left[key], right[key]))
  );
};

/** "12.5", "12.50" and the number 12.5 are one amount. Compared in minor units, never as floats. */
const sameDecimal = (a: unknown, b: unknown): boolean => {
  const left = parseDecimal(typeof a === "number" ? String(a) : a);
  const right = parseDecimal(typeof b === "number" ? String(b) : b);
  if (!left.ok || !right.ok) return false;
  const scale = Math.max(left.value.scale, right.value.scale);
  return (
    rescaleMinor(left.value.minor, left.value.scale, scale) ===
    rescaleMinor(right.value.minor, right.value.scale, scale)
  );
};

const kindOf = <TRow>(column: NormalizedColumn<TRow>): CellEditorKind | undefined => {
  if (column.kind !== "schema") return undefined;
  switch (column.column.type) {
    case "string":
      return "text";
    case "currency":
      return "money";
    case "number":
      return "number";
    case "date":
      return "date";
    case "enum":
    case "boolean":
      return "select";
    default:
      return undefined;
  }
};

const optionsOf = <TRow>(column: NormalizedColumn<TRow>): readonly CellEditorOption[] => {
  if (column.kind !== "schema") return NO_OPTIONS;
  const { column: schema, overlay } = column;
  if (schema.type === "enum") {
    return schema.values.map((value) => ({
      value,
      label: overlay?.enumLabels?.[String(value)] ?? String(value),
    }));
  }
  if (schema.type === "boolean") {
    const labels = overlay?.booleanLabels ?? { true: "Yes", false: "No" };
    return [
      { value: true, label: labels.true },
      { value: false, label: labels.false },
    ];
  }
  return NO_OPTIONS;
};

/** The row's field a column shows, when it has one. */
export const fieldOf = <TRow>(column: NormalizedColumn<TRow>): string | undefined => {
  if (column.kind !== "schema") return undefined;
  const { field } = column.column as { readonly field?: unknown };
  return typeof field === "string" ? field : undefined;
};

/** The editing rules of a column, or undefined when nothing says how to edit it. */
export const cellEditorOf = <TRow>(
  column: NormalizedColumn<TRow>,
  spec: CellEditorSpec<TRow> = {},
): CellEditor<TRow> | undefined => {
  const kind = spec.kind ?? kindOf(column);
  if (kind === undefined) return undefined;
  const options = spec.options ?? (kind === "select" ? optionsOf(column) : NO_OPTIONS);
  const numeric = kind === "money" || kind === "number";
  const required = spec.required === true;

  const scaleFor = (row: TRow): number | undefined => {
    if (kind !== "money") return undefined;
    const own = column.kind === "schema" ? (column.column as { currency?: string }).currency : "";
    const currency = spec.currency?.(row) ?? own;
    return currency ? currencyScale(currency) : 2;
  };

  const parseText = (text: string, row: TRow, ctx: TextContext): ParsedCell => {
    if (kind === "select") {
      const option = options.find(({ label }) => label === text);
      if (option) return { ok: true, value: option.value };
      return text === ""
        ? { ok: true, value: null }
        : {
            ok: false,
            message: editingMessage("editing.paste.unknownOption", { value: text }, ctx),
          };
    }
    if (numeric) {
      const number = normaliseNumber(text, ctx.locale);
      if (!number.ok) {
        return { ok: false, message: editingMessage("editing.invalidNumber", {}, ctx) };
      }
      const scale = scaleFor(row);
      const problem = scale === undefined ? undefined : decimalPlaces(scale, ctx)(number.value);
      return problem === undefined ? number : { ok: false, message: problem };
    }
    if (kind === "date") {
      const date = normaliseDate(text, ctx.locale);
      return date.ok
        ? date
        : { ok: false, message: editingMessage("editing.invalidDate", {}, ctx) };
    }
    const value = normaliseText(text, Infinity);
    const problem =
      spec.maxLength === undefined || !value.ok
        ? undefined
        : maxLength(spec.maxLength, ctx)(value.value);
    return problem === undefined && value.ok ? value : { ok: false, message: problem ?? "" };
  };

  return {
    kind,
    options,
    required,
    multiline: kind === "text" && spec.multiline === true,
    accepts(value) {
      if (isEmpty(value)) return true;
      if (kind === "text" && spec.multiline !== true && /[\r\n]/.test(String(value))) return false;
      if (kind === "date") return typeof value === "string" && ISO_DATE.test(value);
      if (numeric) return parseDecimal(typeof value === "number" ? String(value) : value).ok;
      return kind === "select" || typeof value !== "object";
    },
    seed(value, ctx) {
      if (kind === "select") {
        return options.find((option) => sameValue(option.value, value))?.label ?? "";
      }
      if (isEmpty(value)) return "";
      // "1.234" typed in de-DE is one thousand two hundred and thirty-four: the decimal separator of
      // the seed has to be the one that `normaliseNumber` reads back.
      return numeric
        ? String(value).replace(".", localeInfo(ctx.locale).decimal)
        : (value as string | number).toString();
    },
    parse(draft, row, ctx) {
      const parsed: ParsedCell =
        typeof draft === "string"
          ? parseText(draft, row, ctx)
          : { ok: true, value: (draft instanceof PickedOption ? draft.value : draft) ?? null };
      return parsed.ok && required && isEmpty(parsed.value)
        ? { ok: false, message: editingMessage("editing.required", {}, ctx) }
        : parsed;
    },
    same(a, b) {
      if (isEmpty(a) || isEmpty(b)) return isEmpty(a) && isEmpty(b);
      if (sameValue(a, b) || (numeric && sameDecimal(a, b))) return true;
      return kind === "text" && String(a).trim() === String(b).trim();
    },
    format(value, row, ctx) {
      if (isEmpty(value)) return "";
      const field = fieldOf(column);
      const next = field === undefined ? row : ({ ...row, [field]: value } as TRow);
      try {
        return defaultFormatValue(value, next, column, { ...ctx, now: () => Date.now() });
      } catch {
        return String(value); // a formatter that only knows the values it was given so far
      }
    },
  };
};
