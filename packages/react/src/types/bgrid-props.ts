import type { Adapter, GridApi, GridError, GridState, FormatContext } from "@bgrid/core";
import type { ReactNode } from "react";
import type { CustomRendererRegistry, ReactColumnOverlay } from "./react-column-overlay";

export interface RenderContext<TRow> extends FormatContext {
  gridApi: GridApi<TRow>;
  isFocused: boolean;
  isSelected: boolean;
  isInRangeSelection: boolean;
}

export interface BGridSlots<_TRow> {
  renderLoading?: () => ReactNode;
  renderError?: (error: GridError) => ReactNode;
  renderEmpty?: () => ReactNode;
}

interface BGridControlledProps<TRow> extends BGridSlots<TRow> {
  api: GridApi<TRow>;
  customRenderers?: CustomRendererRegistry<TRow>;
  prefetchColumns?: number;
  adapter?: never;
  columns?: never;
  initialState?: never;
  getRowId?: never;
}

interface BGridInlineProps<TRow> extends BGridSlots<TRow> {
  adapter: Adapter<TRow>;
  getRowId: (row: TRow) => string;
  columns?: readonly ReactColumnOverlay<TRow>[];
  initialState?: GridState<TRow>;
  customRenderers?: CustomRendererRegistry<TRow>;
  prefetchColumns?: number;
  api?: never;
}

export type BGridProps<TRow> = BGridControlledProps<TRow> | BGridInlineProps<TRow>;

export type {
  CellRendererProps,
  CustomRendererRegistry,
  ReactColumnOverlay,
} from "./react-column-overlay";
