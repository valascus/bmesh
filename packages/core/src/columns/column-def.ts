import type { Operator } from "../filtering/operators";

export type ColumnType = "number" | "string" | "date" | "currency" | "boolean" | "enum" | "actions" | "custom";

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

export interface Action<TRow> {
  id: string;
  label: string;
  icon?: string;
  tone?: "danger" | "success" | "warning" | "info" | "neutral";
  visible?: (row: TRow) => boolean;
  disabled?: (row: TRow) => boolean;
  requiresConfirm?: boolean;
  onClick: (row: TRow) => void | Promise<void>;
}

export interface ActionsColumnDef<TRow> extends ColumnBase<TRow> {
  type: "actions";
  actions: readonly Action<TRow>[];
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

export const isFieldBackedColumn = <TRow>(column: ColumnDef<TRow>): column is FieldBackedColumnDef<TRow> =>
  "field" in column && typeof column.field === "string";

export const getColumnValue = <TRow>(column: ColumnDef<TRow>, row: TRow): unknown => {
  if (column.valueGetter) {
    return column.valueGetter(row);
  }

  if (isFieldBackedColumn(column)) {
    return row[column.field];
  }

  return undefined;
};
