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
  type GridApi,
  type NormalizedColumn,
} from "@bmesh/core";
import { deepValueEquals, enumLabel, resolveGridMessage } from "@bmesh/core/internal";
import { localeInfo } from "../locale";
import { fieldMessage } from "../messages";
import { normaliseDate, normaliseNumber, normaliseText } from "../normalise";
import { decimalPlaces, maxLength } from "../validators";
import { internalOf } from "../internal-api";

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

/** Typed text. It is a number or a date in this one locale only. */
export class LocalText {
  constructor(
    readonly text: string,
    readonly locale: string,
  ) {}
}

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
  /** The clock of the grid. */
  readonly now: () => number;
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
  /** What was entered and is not saved, as text in the locale of `ctx`. */
  textOf(draft: unknown, ctx: TextContext): string;
  /** The exact value, without the rules of the row (`required`, decimals, length). */
  read(draft: unknown, ctx: TextContext): ParsedCell;
  /** Typed text (`LocalText`), or a value that a custom editor set. */
  parse(draft: unknown, row: TRow, ctx: TextContext): ParsedCell;
  same(a: unknown, b: unknown): boolean;
  format(value: unknown, row: TRow, ctx: TextContext): string;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const NO_OPTIONS: readonly CellEditorOption[] = [];

const isEmpty = (value: unknown): boolean => value === null || value === undefined || value === "";

/** Equal as values: exact, or structurally for plain data. */
export const sameValue = deepValueEquals;

/** An amount as the adapter gives it: a decimal string, or a number. */
const decimalOf = (value: unknown) =>
  parseDecimal(typeof value === "number" ? String(value) : value);

/** "12.5", "12.50" and the number 12.5 are one amount. Compared in minor units, never as floats. */
const sameDecimal = (a: unknown, b: unknown): boolean => {
  const left = decimalOf(a);
  const right = decimalOf(b);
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

const optionsOf = <TRow>(
  column: NormalizedColumn<TRow>,
  messages: BMeshMessages,
): readonly CellEditorOption[] => {
  if (column.kind !== "schema") return NO_OPTIONS;
  const { column: schema, overlay } = column;
  if (schema.type === "enum") {
    return schema.values.map((value) => ({
      value,
      label: String(enumLabel(overlay?.enumLabels, value)),
    }));
  }
  if (schema.type === "boolean") {
    // The words of the grid itself, see `defaultFormatValue`.
    const labels = overlay?.booleanLabels ?? {
      true: resolveGridMessage(messages, "grid.yes", "en"),
      false: resolveGridMessage(messages, "grid.no", "en"),
    };
    return [
      { value: true, label: labels.true },
      { value: false, label: labels.false },
    ];
  }
  return NO_OPTIONS;
};

/** How the grid writes texts now. */
export const contextOf = <TRow>(api: GridApi<TRow>): TextContext => {
  const { locale = "en-US", messages = {} } = api.getSnapshot();
  return { locale, messages, now: internalOf(api)._now };
};
export const columnIn = <TRow>(
  api: GridApi<TRow>,
  columnId: string,
): NormalizedColumn<TRow> | undefined =>
  api.getNormalizedColumns().find(({ id }) => id === columnId);
export const headerOf = <TRow>(column: NormalizedColumn<TRow>): string =>
  column.overlay?.header ??
  (column.kind === "schema" ? column.column.header : undefined) ??
  column.id;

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
  messages: BMeshMessages = {},
): CellEditor<TRow> | undefined => {
  const kind = spec.kind ?? kindOf(column);
  if (kind === undefined) return undefined;
  const options = spec.options ?? (kind === "select" ? optionsOf(column, messages) : NO_OPTIONS);
  const numeric = kind === "money" || kind === "number";
  const required = spec.required === true;

  const scaleFor = (row: TRow): number | undefined => {
    if (kind !== "money") return undefined;
    const own = column.kind === "schema" ? (column.column as { currency?: string }).currency : "";
    const currency = spec.currency?.(row) ?? own;
    return currency ? currencyScale(currency) : 2;
  };

  const invalid = (
    key: "editing.invalidNumber" | "editing.invalidDate",
    ctx: TextContext,
  ): ParsedCell => ({ ok: false, message: fieldMessage(key, {}, ctx) });

  /** The exact value, without the rules of the row. A value is never read as text of a locale. */
  const read = (draft: unknown, ctx: TextContext): ParsedCell => {
    if (draft instanceof PickedOption) return { ok: true, value: draft.value };
    const typed = draft instanceof LocalText ? draft : undefined;
    const value = typed ? typed.text : draft;
    if (isEmpty(value)) return { ok: true, value: null };
    if (kind === "select") {
      const option = options.find((each) => (typed ? each.label : each.value) === value);
      if (option) return { ok: true, value: option.value };
      if (typeof value !== "string" || (typed === undefined && options.length === 0)) {
        return { ok: true, value };
      }
      const message = fieldMessage("editing.paste.unknownOption", { value }, ctx);
      return { ok: false, message };
    }
    if (numeric) {
      if (typed) {
        const number = normaliseNumber(typed.text, typed.locale);
        return number.ok ? number : invalid("editing.invalidNumber", ctx);
      }
      const text = String(value).trim();
      return parseDecimal(text).ok
        ? { ok: true, value: text }
        : invalid("editing.invalidNumber", ctx);
    }
    if (kind === "date") {
      const date =
        typed || ISO_DATE.test(String(value))
          ? normaliseDate(String(value), typed?.locale ?? ctx.locale)
          : undefined;
      return date?.ok ? date : invalid("editing.invalidDate", ctx);
    }
    if (typeof value !== "string") return { ok: true, value };
    const text = normaliseText(value, Infinity);
    return text.ok ? text : { ok: false, message: "" };
  };
  const seed = (value: unknown, ctx: TextContext): string => {
    if (kind === "select") {
      return options.find((option) => sameValue(option.value, value))?.label ?? "";
    }
    if (isEmpty(value)) return "";
    // "1.234" typed in de-DE is one thousand two hundred and thirty-four: the decimal separator of
    // the seed has to be the one that `normaliseNumber` reads back.
    return numeric
      ? String(value).replace(".", localeInfo(ctx.locale).decimal)
      : (value as string | number).toString();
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
      if (numeric) return decimalOf(value).ok;
      return kind === "select" || typeof value !== "object";
    },
    read,
    seed,
    textOf(draft, ctx) {
      if (draft instanceof PickedOption) return draft.label;
      if (draft instanceof LocalText && draft.locale === ctx.locale) return draft.text;
      const value = read(draft, ctx);
      if (value.ok) return seed(value.value, ctx);
      return draft instanceof LocalText ? draft.text : String(draft);
    },
    parse(draft, row, ctx) {
      const parsed = read(draft, ctx);
      if (!parsed.ok) return parsed;
      const { value } = parsed;
      if (isEmpty(value)) {
        return required
          ? { ok: false, message: fieldMessage("editing.required", {}, ctx) }
          : parsed;
      }
      const scale = scaleFor(row);
      const problem =
        scale !== undefined
          ? decimalPlaces(scale, ctx)(String(value))
          : kind === "text" && spec.maxLength !== undefined && typeof value === "string"
            ? maxLength(spec.maxLength, ctx)(value)
            : undefined;
      return problem === undefined ? parsed : { ok: false, message: problem };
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
        // A custom column without `formatValue` has no text of its own: the user still has to see it.
        return defaultFormatValue(value, next, column, ctx) || String(value);
      } catch {
        return String(value); // a formatter that only knows the values it was given so far
      }
    },
  };
};
