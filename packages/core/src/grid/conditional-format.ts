import type { FormatContext } from "./column-overlay";

/** A CSS style object. Keys are camelCase CSS properties; values are strings or numbers. */
export type CellStyleObject = Readonly<Record<string, string | number>>;

/** A class-name value: a literal string, or a callback over the raw cell value. */
export type CellClassNameConfig<TRow> =
  | string
  | ((value: unknown, row: TRow, ctx: FormatContext) => string | undefined);

/** Map of class-name -> predicate over the raw cell value. */
export type CellClassRules<TRow> = Readonly<
  Record<string, (value: unknown, row: TRow, ctx: FormatContext) => boolean>
>;

/** Inline style value: a static object, a callback, or an array of either (merged left-to-right). */
export type CellStyleConfig<TRow> =
  | CellStyleObject
  | ((value: unknown, row: TRow, ctx: FormatContext) => CellStyleObject)
  | ReadonlyArray<
      CellStyleObject | ((value: unknown, row: TRow, ctx: FormatContext) => CellStyleObject)
    >;

export interface CellFormatConfig<TRow> {
  cellClassName?: CellClassNameConfig<TRow>;
  cellClassRules?: CellClassRules<TRow>;
  cellStyle?: CellStyleConfig<TRow>;
}

export type RowClassNameConfig<TRow> =
  | string
  | ((row: TRow, ctx: FormatContext) => string | undefined);

export type RowClassRules<TRow> = Readonly<
  Record<string, (row: TRow, ctx: FormatContext) => boolean>
>;

export type RowStyleConfig<TRow> =
  | CellStyleObject
  | ((row: TRow, ctx: FormatContext) => CellStyleObject)
  | ReadonlyArray<CellStyleObject | ((row: TRow, ctx: FormatContext) => CellStyleObject)>;

export interface RowFormatConfig<TRow> {
  rowClassName?: RowClassNameConfig<TRow>;
  rowClassRules?: RowClassRules<TRow>;
  rowStyle?: RowStyleConfig<TRow>;
}

const pushClass = (out: string[], value: string | undefined): void => {
  if (value === undefined) return;
  for (const token of value.split(/\s+/)) {
    if (token.length > 0 && !out.includes(token)) out.push(token);
  }
};

export const deriveCellClasses = <TRow>(
  config: CellFormatConfig<TRow> | undefined,
  value: unknown,
  row: TRow,
  ctx: FormatContext,
): string[] => {
  const out: string[] = [];
  if (!config) return out;
  if (typeof config.cellClassName === "function") {
    pushClass(out, config.cellClassName(value, row, ctx));
  } else if (typeof config.cellClassName === "string") {
    pushClass(out, config.cellClassName);
  }
  if (config.cellClassRules) {
    for (const [className, predicate] of Object.entries(config.cellClassRules)) {
      if (predicate(value, row, ctx)) pushClass(out, className);
    }
  }
  return out;
};

const mergeStyles = (parts: ReadonlyArray<CellStyleObject>): CellStyleObject | undefined => {
  let merged: Record<string, string | number> | undefined;
  for (const part of parts) {
    for (const [key, val] of Object.entries(part)) {
      if (merged === undefined) merged = {};
      merged[key] = val;
    }
  }
  return merged;
};

export const deriveCellStyle = <TRow>(
  config: CellFormatConfig<TRow> | undefined,
  value: unknown,
  row: TRow,
  ctx: FormatContext,
): CellStyleObject | undefined => {
  if (!config || config.cellStyle === undefined) return undefined;
  const entries = Array.isArray(config.cellStyle) ? config.cellStyle : [config.cellStyle];
  const resolved = entries.map((entry) =>
    typeof entry === "function" ? entry(value, row, ctx) : entry,
  );
  return mergeStyles(resolved);
};

export const deriveRowClasses = <TRow>(
  config: RowFormatConfig<TRow> | undefined,
  row: TRow,
  ctx: FormatContext,
): string[] => {
  const out: string[] = [];
  if (!config) return out;
  if (typeof config.rowClassName === "function") {
    pushClass(out, config.rowClassName(row, ctx));
  } else if (typeof config.rowClassName === "string") {
    pushClass(out, config.rowClassName);
  }
  if (config.rowClassRules) {
    for (const [className, predicate] of Object.entries(config.rowClassRules)) {
      if (predicate(row, ctx)) pushClass(out, className);
    }
  }
  return out;
};

export const deriveRowStyle = <TRow>(
  config: RowFormatConfig<TRow> | undefined,
  row: TRow,
  ctx: FormatContext,
): CellStyleObject | undefined => {
  if (!config || config.rowStyle === undefined) return undefined;
  const entries = Array.isArray(config.rowStyle) ? config.rowStyle : [config.rowStyle];
  const resolved = entries.map((entry) => (typeof entry === "function" ? entry(row, ctx) : entry));
  return mergeStyles(resolved);
};
