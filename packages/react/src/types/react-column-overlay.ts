import type { ColumnOverlay, NormalizedColumn } from "@bmesh/core";
import type { ReactNode } from "react";
import type { RenderContext } from "./bmesh-props";
import type { RenderEditor } from "./editor";

export interface CellRendererProps<TRow> {
  value: unknown;
  row: TRow;
  rowId: string;
  column: NormalizedColumn<TRow>;
  ctx: RenderContext<TRow>;
}

export interface ReactColumnOverlay<TRow> extends ColumnOverlay<TRow> {
  renderCell?: (props: CellRendererProps<TRow>) => ReactNode;
  /** A custom cell editor. Used by `@bmesh/editing/react` only. */
  renderEditor?: RenderEditor<TRow>;
}

export type CustomRendererRegistry<TRow> = Readonly<
  Record<string, (props: CellRendererProps<TRow>) => ReactNode>
>;
