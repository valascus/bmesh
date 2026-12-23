import type { ColumnDef } from "../columns/column-def";
import { gridError, type GridError } from "../adapter/errors";
import type { ColumnLayoutState } from "../grid/column-layout";
import type { NormalizedColumn } from "../grid/column-overlay";
import { enumLabel } from "../grid/default-format-value";
import { resolveColumnValues } from "../values/column-values-model";

/** A column of a file, or of copied text. */
export interface OutputColumn<TRow> {
  readonly id: string;
  readonly header: string;
  /** For a column that only the view has: its overlay, a `custom` column with a `valueGetter`. */
  readonly column: ColumnDef<TRow>;
  readonly of: NormalizedColumn<TRow>;
  /** `exportValue`, else the label of a status, else the raw value. */
  readonly value: (row: TRow) => unknown;
}

/** Undefined for columns without a value of their own: checkboxes, actions, markers. */
export const outputColumn = <TRow>(of: NormalizedColumn<TRow>): OutputColumn<TRow> | undefined => {
  const { id, overlay } = of;
  const column = of.kind === "schema" ? of.column : (overlay as ColumnDef<TRow>);
  const isDerived = !("field" in column && column.field) && !column.valueGetter;
  if (column.type === "actions" || column.system || (isDerived && !column.exportValue)) {
    return undefined;
  }
  const { exportValue } = resolveColumnValues(column);
  const labels = column.exportValue ? undefined : overlay?.enumLabels;
  return {
    id,
    header: overlay?.header ?? column.header ?? id,
    column,
    of,
    value: (row) => enumLabel(labels, exportValue(row)),
  };
};

/**
 * A column of copied text: `copyValue`, else what a file has. A column without a value is an empty cell, or
 * the cells after it would move to the left.
 */
export const copiedColumn = <TRow>(
  of: NormalizedColumn<TRow>,
): OutputColumn<TRow> & { readonly isEmpty: boolean } => {
  const own = outputColumn(of);
  const column = of.kind === "schema" ? of.column : (of.overlay as ColumnDef<TRow>);
  const value = column.type === "actions" || column.system ? undefined : column.copyValue;
  return {
    id: of.id,
    header: "",
    column,
    of,
    ...own,
    value: value ?? own?.value ?? (() => null),
    isEmpty: !value && !own,
  };
};

/** The columns of a file: the visible ones as they are shown, all of them, or these. */
export const outputColumns = <TRow>(
  { visibleStart, visibleMain, visibleEnd, hidden }: ColumnLayoutState<TRow>,
  /** The columns that the loaded rows have a value for. */
  schema: readonly ColumnDef<TRow>[],
  wanted: "visible" | "all" | readonly string[] = "visible",
): readonly OutputColumn<TRow>[] => {
  const shown = [...visibleStart, ...visibleMain, ...visibleEnd];
  const all = typeof wanted === "string" && wanted === "visible" ? shown : [...shown, ...hidden];
  const from =
    typeof wanted === "string"
      ? all
      : wanted.flatMap((id) => all.find((column) => column.id === id) ?? []);
  return from
    .filter(({ kind, id }) => kind !== "schema" || schema.some((column) => column.id === id))
    .flatMap((column) => outputColumn(column) ?? []);
};

/** Says which of the wanted columns cannot be in a file: one is never left out in silence. */
export const missingColumn = <TRow>(
  columns: readonly OutputColumn<TRow>[],
  wanted: "visible" | "all" | readonly string[] | undefined,
): GridError | undefined => {
  const id =
    typeof wanted === "object" ? wanted.find((w) => !columns.some((c) => c.id === w)) : undefined;
  return id === undefined
    ? undefined
    : gridError("validation", `Column "${id}" has no values to export.`);
};
