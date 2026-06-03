import type { Operator } from "../filtering/operators";
import type { GridApi } from "../grid/grid-api";
import type { Selection } from "../selection/selection";

export type ColumnType =
  | "number"
  | "string"
  | "date"
  | "currency"
  | "boolean"
  | "enum"
  | "actions"
  | "custom";

export type Field<TRow> = Extract<keyof TRow, string>;

export type ValueGetter<TRow> = (row: TRow) => unknown;

export interface ColumnBase<TRow> {
  id: string;
  header?: string;
  width?: number;
  hidden?: boolean;
  pinned?: "start" | "end";
  valueGetter?: ValueGetter<TRow>;
  filterOperators?: readonly Operator[];
  /** DEV-only: a one-time console.warn fires when this column's filter value is serialized. No redaction in v1. */
  sensitive?: boolean;
}

export interface FieldColumnBase<TRow> extends ColumnBase<TRow> {
  field: Field<TRow>;
}

export interface NumberColumnDef<TRow> extends FieldColumnBase<TRow> {
  type: "number";
}

export interface StringColumnDef<TRow> extends FieldColumnBase<TRow> {
  type: "string";
}

export interface DateColumnDef<TRow> extends FieldColumnBase<TRow> {
  type: "date";
}

export interface CurrencyColumnDef<TRow> extends FieldColumnBase<TRow> {
  type: "currency";
  currency?: string;
}

export interface BooleanColumnDef<TRow> extends FieldColumnBase<TRow> {
  type: "boolean";
}

export interface EnumColumnDef<TRow> extends FieldColumnBase<TRow> {
  type: "enum";
  values: readonly unknown[];
}

export interface ActionContext<TRow> {
  gridApi: GridApi<TRow>;
  /** Re-fetch the currently loaded ranges after a mutation completes. */
  refresh: () => void;
  /** Close the menu/dialog the action was invoked from (no-op for inline buttons). */
  closeMenu: () => void;
}

export interface ActionBase {
  id: string;
  label: string;
  icon?: string;
  tone?: "danger" | "success" | "warning" | "info" | "neutral";
  requiresConfirm?: boolean;
}

export interface RowAction<TRow> extends ActionBase {
  scope: "row";
  visible?: (row: TRow, ctx: ActionContext<TRow>) => boolean;
  disabled?: (row: TRow, ctx: ActionContext<TRow>) => boolean;
  onClick: (row: TRow, ctx: ActionContext<TRow>) => void | Promise<void>;
}

export interface BulkAction<TRow> extends ActionBase {
  scope: "bulk";
  visible?: (selection: Selection<TRow>, ctx: ActionContext<TRow>) => boolean;
  disabled?: (selection: Selection<TRow>, ctx: ActionContext<TRow>) => boolean;
  onClick: (selection: Selection<TRow>, ctx: ActionContext<TRow>) => void | Promise<void>;
}

export type Action<TRow> = RowAction<TRow> | BulkAction<TRow>;

export interface ActionsColumnDef<TRow> extends ColumnBase<TRow> {
  type: "actions";
  actions: readonly RowAction<TRow>[];
}

export interface CustomColumnDef<TRow> extends ColumnBase<TRow> {
  type: "custom";
  subtype?: string;
  field?: Field<TRow>;
}

export type FieldBackedColumnDef<TRow> =
  | NumberColumnDef<TRow>
  | StringColumnDef<TRow>
  | DateColumnDef<TRow>
  | CurrencyColumnDef<TRow>
  | BooleanColumnDef<TRow>
  | EnumColumnDef<TRow>
  | (CustomColumnDef<TRow> & { field: Field<TRow> });

export type ColumnDef<TRow> =
  | NumberColumnDef<TRow>
  | StringColumnDef<TRow>
  | DateColumnDef<TRow>
  | CurrencyColumnDef<TRow>
  | BooleanColumnDef<TRow>
  | EnumColumnDef<TRow>
  | ActionsColumnDef<TRow>
  | CustomColumnDef<TRow>;

export const isFieldBackedColumn = <TRow>(
  column: ColumnDef<TRow>,
): column is FieldBackedColumnDef<TRow> => "field" in column && typeof column.field === "string";

export const getColumnValue = <TRow>(column: ColumnDef<TRow>, row: TRow): unknown => {
  if (isFieldBackedColumn(column)) {
    return row[column.field];
  }

  if (column.valueGetter) {
    return column.valueGetter(row);
  }

  return undefined;
};
