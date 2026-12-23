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

type OrFrom<TArgs extends readonly unknown[], T> = T | ((...args: TArgs) => T);

/** The fixed or computed class, then the class of every rule that holds for `args`. */
const classesOf = <TArgs extends readonly unknown[]>(
  className: OrFrom<TArgs, string | undefined>,
  rules: Readonly<Record<string, (...args: TArgs) => boolean>> | undefined,
  args: TArgs,
): string[] => {
  const out: string[] = [];
  if (typeof className === "function") pushClass(out, className(...args));
  else if (typeof className === "string") pushClass(out, className);
  for (const [ruleClass, holds] of Object.entries(rules ?? {})) {
    if (holds(...args)) pushClass(out, ruleClass);
  }
  return out;
};

export const deriveCellClasses = <TRow>(
  config: CellFormatConfig<TRow> | undefined,
  value: unknown,
  row: TRow,
  ctx: FormatContext,
): string[] => {
  return classesOf(config?.cellClassName, config?.cellClassRules, [value, row, ctx]);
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

const styleOf = <TArgs extends readonly unknown[]>(
  style: OrFrom<TArgs, CellStyleObject> | readonly OrFrom<TArgs, CellStyleObject>[] | undefined,
  args: TArgs,
): CellStyleObject | undefined => {
  if (style === undefined) return undefined;
  const entries = (Array.isArray(style) ? style : [style]) as OrFrom<TArgs, CellStyleObject>[];
  return mergeStyles(
    entries.map((entry) => (typeof entry === "function" ? entry(...args) : entry)),
  );
};

export const deriveCellStyle = <TRow>(
  config: CellFormatConfig<TRow> | undefined,
  value: unknown,
  row: TRow,
  ctx: FormatContext,
): CellStyleObject | undefined => {
  return styleOf(config?.cellStyle, [value, row, ctx]);
};

export const deriveRowClasses = <TRow>(
  config: RowFormatConfig<TRow> | undefined,
  row: TRow,
  ctx: FormatContext,
): string[] => {
  return classesOf(config?.rowClassName, config?.rowClassRules, [row, ctx]);
};

export const deriveRowStyle = <TRow>(
  config: RowFormatConfig<TRow> | undefined,
  row: TRow,
  ctx: FormatContext,
): CellStyleObject | undefined => {
  return styleOf(config?.rowStyle, [row, ctx]);
};
