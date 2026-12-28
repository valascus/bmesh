import type { Operator } from "../filtering/operators";
import type { GridApi } from "../grid/grid-api";
import type { Selection } from "../selection/sel";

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

/** Where a column's value comes from; absent = a plain field/valueGetter column (master plan §5 D-17). */
export type ColumnSource = { readonly kind: "computed"; readonly expression: string };

/**
 * Per-role value accessors and column flags (master plan §7.15, D-24). Every member is optional.
 * The plan's row-level `currency?: (row) => string | null` is deferred: it conflicts with the
 * existing static `CurrencyColumnDef.currency: string` and belongs to the "money" column type.
 */
export interface ColumnValueModel<TRow> {
  /** In-memory sort key (default: field value); nulls per `SortClause.nulls` (master plan §7.15, D-24). */
  sortValue?: (row: TRow) => string | number | bigint | null;
  /** In-memory filter value (default: field value) (master plan §7.15, D-24). */
  filterValue?: (row: TRow) => unknown;
  /** Quick-search text (default: formatted string); `false` = not searchable (master plan §7.15, D-24). */
  searchText?: ((row: TRow) => string | null) | false;
  /** CSV/XLSX value (default: raw value) (master plan §7.15, D-24, D-29). */
  exportValue?: (row: TRow) => string | number | boolean | Date | null;
  /** TSV clipboard value (default: `exportValue`) (master plan §7.15, D-24, D-29). */
  copyValue?: (row: TRow) => string | number | null;
  /** Field or computed column id a remote adapter sorts/filters/searches on (master plan §7.15, D-24). */
  serverKey?: string;
  /** Unit shown on range labels and chips, e.g. "%" (master plan §7.15). */
  filterUnit?: string;
  /**
   * Whether the rows can be grouped by this column. Default: true for a column with a `field` that is
   * no amount (`currency`) and not `custom`. Checked for `setGroupBy`, states, views and the menus.
   */
  groupable?: boolean;
  /** Ellipsis plus delegated tooltip (master plan §7.15). */
  truncate?: boolean;
  /** Column cannot be hidden by the user (master plan §7.15). */
  lockVisible?: boolean;
  /** Selection/actions/marker column: excluded from view state, chooser and menus (master plan §7.15). */
  system?: boolean;
  /** Cell editability gate (master plan §7.15, D-18). */
  editable?: boolean | ((row: TRow) => boolean);
  /** Create-item behaviour for draft rows (master plan §7.15, D-18). */
  creatable?: { readonly required?: boolean; readonly fixedBy?: string } | false;
  /**
   * What the cells show depends on today: they are written again when the day changes in the time zone of
   * the `clock` option, without a request (master plan §7.15, §8.18.3).
   */
  usesClock?: boolean;
}

export interface ColumnBase<TRow> extends ColumnValueModel<TRow> {
  /** Computed (virtual) column definition (master plan §5 D-17). */
  source?: ColumnSource;
  id: string;
  header?: string;
  width?: number;
  /** Hidden at first: until the state, a view or the user shows it. Reset hides it again. */
  hidden?: boolean;
  pinned?: "start" | "end";
  valueGetter?: ValueGetter<TRow>;
  filterOperators?: readonly Operator[];
  /** DEV-only: a one-time console.warn fires when this column's filter value is serialized. No redaction yet. */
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
  /**
   * The IANA time zone of its moments, "Europe/Lisbon": a `Date`, a time in ms and text with a zone are the
   * day and the hour there, in the cell, in a filter and in a file. Default: the zone of the system. Text
   * without a zone, such as "2026-03-05", is that day everywhere.
   */
  timeZone?: string;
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
  /** Runs only after a yes of `requestConfirm`; without that prop the action does not run. */
  requiresConfirm?: boolean;
}

export interface RowAction<TRow> extends ActionBase {
  scope: "row";
  visible?: (row: TRow, ctx: ActionContext<TRow>) => boolean;
  disabled?: (row: TRow, ctx: ActionContext<TRow>) => boolean;
  /**
   * Asked while the action is disabled: why. Said by the context menu of `@bmesh/base-ui`, and by the
   * buttons of a column with `renderCell: renderRowActions` of `@bmesh/react`.
   */
  disabledReason?: (row: TRow, ctx: ActionContext<TRow>) => string | undefined;
  onClick: (row: TRow, ctx: ActionContext<TRow>) => void | Promise<void>;
}

/** Whether an action is disabled, and why: "Only approved accounts can be closed" (R-PRO-13). */
export interface DisabledState {
  readonly disabled: boolean;
  /** Said by the button while it is disabled. Then it can still be focused. */
  readonly reason?: string | undefined;
}

export interface BulkAction<TRow> extends ActionBase {
  scope: "bulk";
  visible?: (selection: Selection<TRow>, ctx: ActionContext<TRow>) => boolean;
  disabled?: (selection: Selection<TRow>, ctx: ActionContext<TRow>) => boolean | DisabledState;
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

/** Whether rows can be grouped by a column (`groupable`, and its default): what the grid and its menus allow. */
export const isGroupable = <TRow>(column: ColumnDef<TRow>): boolean =>
  isFieldBackedColumn(column) &&
  !column.system &&
  (column.groupable ?? !["currency", "custom"].includes(column.type));

/** The column that a filter, a sort, a group or a sum of this field means: the first one that has it. */
export const columnOfField = <TRow>(
  columns: readonly ColumnDef<TRow>[],
  field: string | undefined,
): FieldBackedColumnDef<TRow> | undefined =>
  columns.find(
    (column): column is FieldBackedColumnDef<TRow> =>
      isFieldBackedColumn(column) && column.field === field,
  );

export const getColumnValue = <TRow>(column: ColumnDef<TRow>, row: TRow): unknown => {
  return isFieldBackedColumn(column) ? row[column.field] : column.valueGetter?.(row);
};
