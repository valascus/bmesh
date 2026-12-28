import type { ColumnOverlay, GridApi, NormalizedColumn } from "@bmesh/core";
import type { ReactNode } from "react";
import type { RenderContext } from "./bmesh-props";
import type { RenderEditor } from "./editor";

export interface CellRendererProps<TRow, TValue = unknown> {
  value: TValue;
  row: TRow;
  rowId: string;
  column: NormalizedColumn<TRow>;
  ctx: RenderContext<TRow>;
}

export interface HeaderLabelProps<TRow> {
  api: GridApi<TRow>;
  column: NormalizedColumn<TRow>;
  /** The name of the column, which stays its accessible name. */
  label: string;
}

export interface ReactColumnOverlay<TRow> extends ColumnOverlay<TRow> {
  renderCell?: (props: CellRendererProps<TRow>) => ReactNode;
  /**
   * What the header shows in place of the name of the column: an icon, a unit, a help button. Sorting,
   * resizing, moving, the header's controls, the accessible name and `aria-sort` stay. Put a control of
   * your own in an element with `data-bmesh-header-control`, so that its click does not sort.
   */
  renderHeaderLabel?: (props: HeaderLabelProps<TRow>) => ReactNode;
  /**
   * @internal The whole header cell of a column that cannot be sorted, moved, resized or filtered:
   * the checkbox column.
   */
  renderHeader?: (props: {
    readonly api: GridApi<TRow>;
    readonly announce: ((message: string) => void) | undefined;
  }) => ReactNode;
  /** A custom cell editor. Used by `@bmesh/editing/react` only. */
  renderEditor?: RenderEditor<TRow>;
}

export type CustomRendererRegistry<TRow> = Readonly<
  Record<string, (props: CellRendererProps<TRow>) => ReactNode>
>;
