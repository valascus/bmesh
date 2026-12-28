import type {
  ActionsColumnDef,
  ColumnLayoutState,
  Field,
  GridApi,
  NormalizedColumn,
  RowAction,
} from "@bmesh/core";

/** Type of a column; a view-only column without one is `custom`. */
export const columnTypeOf = <TRow>(column: NormalizedColumn<TRow>): string => {
  if (column.kind === "schema") return column.column.type;
  return column.overlay.type ?? "custom";
};

/** @internal The row actions of a column: of its buttons, and of the menu of `<DataGrid>`. */
export const actionsOf = <TRow>(
  column: NormalizedColumn<TRow>,
): readonly RowAction<TRow>[] | undefined => {
  if (column.kind !== "schema") return column.overlay.actions;
  const { overlay, column: own } = column;
  // Of the page first: they may read what a component has now, and an adapter keeps those it was made with.
  return own.type === "actions" && overlay?.actions?.length
    ? overlay.actions
    : (own as Partial<ActionsColumnDef<TRow>>).actions;
};

/** The field that the column shows, which is what it filters and groups by. */
export const fieldOf = <TRow>(column: NormalizedColumn<TRow>): Field<TRow> | undefined =>
  column.kind === "schema" && "field" in column.column ? column.column.field : undefined;

/** Header text: the view's, else the schema's, else the id. */
export const columnHeaderOf = <TRow>(column: NormalizedColumn<TRow>): string =>
  column.overlay?.header ??
  (column.kind === "schema" ? column.column.header : undefined) ??
  column.id;

/** Every column id in the order of the state; ids that the state does not name come last. */
export const columnOrderOf = <TRow>(api: GridApi<TRow>): string[] => [
  ...new Set([
    ...api.getState().columns.order,
    ...api.getNormalizedColumns().map((column) => column.id),
  ]),
];

/** Every visible column in display order: pinned to the start, main, pinned to the end. */
export const visibleColumnsOf = <TRow>(
  layout: ColumnLayoutState<TRow>,
): readonly NormalizedColumn<TRow>[] => [
  ...layout.visibleStart,
  ...layout.visibleMain,
  ...layout.visibleEnd,
];
