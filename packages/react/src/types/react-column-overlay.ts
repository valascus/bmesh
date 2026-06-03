import type { ColumnOverlay, NormalizedColumn } from "@hbfs-grid/core";
import type { ReactNode } from "react";
import type { RenderContext } from "./hbfs-grid-props";

export interface CellRendererProps<TRow> {
  value: unknown;
  row: TRow;
  rowId: string;
  column: NormalizedColumn<TRow>;
  ctx: RenderContext<TRow>;
}

export interface ReactColumnOverlay<TRow> extends ColumnOverlay<TRow> {
  renderCell?: (props: CellRendererProps<TRow>) => ReactNode;
}

export type CustomRendererRegistry<TRow> = Readonly<
  Record<string, (props: CellRendererProps<TRow>) => ReactNode>
>;
