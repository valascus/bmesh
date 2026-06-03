import type { GridApi } from "@hbfs-grid/core";
import type { ReactNode } from "react";

export interface GridMatch {
  leftIds: readonly string[];
  rightIds: readonly string[];
}

export interface MatchSet {
  matches: readonly GridMatch[];
}

export interface PartnerRef {
  gridName: string;
  rowId: string;
}

export interface MatchIndex {
  partnersOf(gridName: string, rowId: string): readonly PartnerRef[];
}

export type PartnerTier = "in-window" | "cached" | "unloaded";

export interface PairEvent {
  sourceGridName: string;
  sourceRowId: string;
  partners: readonly { gridName: string; rowId: string; tier: PartnerTier }[];
  visibleCount: number;
  hiddenCount: number;
}

export interface PairedGrid<TRow = unknown> {
  name: string;
  api: GridApi<TRow>;
}

export type MultiGridLayout = "side-by-side" | "stacked";

export interface CreateMultiGridOptions<TLeft = unknown, TRight = unknown> {
  // `GridApi<TRow>` is invariant, so a concrete `GridApi<Row>` is not assignable to
  // `GridApi<unknown>`. Parameterizing the two row types (defaulting to `unknown`) lets
  // callers pass strongly-typed grids of differing row types without casting; the
  // coordinator only uses row-id-keyed, row-type-agnostic methods (highlight /
  // scrollToRow / getRow / getSnapshot.rowIdByIndex).
  grids: readonly [PairedGrid<TLeft>, PairedGrid<TRight>];
  matchSet: MatchSet;
  pairing?: "click" | "focus";
  highlightClassName?: string;
  scrollPartnerIntoView?: boolean;
  onPair?: (event: PairEvent) => void;
  onClearPair?: () => void;
}

export interface MultiGridCoordinator {
  readonly matchIndex: MatchIndex;
  pair(gridName: string, rowId: string): void;
  clearPair(): void;
  destroy(): void;
}

export interface MultiGridProps<TLeft = unknown, TRight = unknown> {
  // See CreateMultiGridOptions.grids — the two row types default to `unknown` and accept
  // concrete typed grids of differing row types without casting.
  grids: readonly [PairedGrid<TLeft>, PairedGrid<TRight>];
  matchSet: MatchSet;
  layout?: MultiGridLayout;
  pairing?: "click" | "focus";
  highlightClassName?: string;
  scrollPartnerIntoView?: boolean;
  onPair?: (event: PairEvent) => void;
  onClearPair?: () => void;
  children: readonly ReactNode[];
}
