import type { GridState } from "./grid-state";
import type { NormalizedColumn } from "./column-overlay";

export interface ColumnLayoutState<TRow> {
  visibleStart: readonly NormalizedColumn<TRow>[];
  visibleMain: readonly NormalizedColumn<TRow>[];
  visibleEnd: readonly NormalizedColumn<TRow>[];
  hidden: readonly NormalizedColumn<TRow>[];
  widths: Readonly<Record<string, number>>;
  totalWidth: number;
}

export interface ColumnLayoutDefaults {
  defaultWidth: number;
  /** The measured width of a column that is `"auto"`; undefined while there is nothing to measure. */
  auto?: ((columnId: string) => number | undefined) | undefined;
}

const overlayWidth = <TRow>(col: NormalizedColumn<TRow>): number | undefined => {
  if (col.kind === "schema") return col.overlay?.width ?? col.column.width;
  return col.overlay.width;
};

const overlayPin = <TRow>(col: NormalizedColumn<TRow>): "start" | "end" | undefined => {
  if (col.kind === "schema") return col.overlay?.pinned ?? col.column.pinned;
  return col.overlay.pinned;
};

export const computeColumnLayout = <TRow>(
  normalized: readonly NormalizedColumn<TRow>[],
  state: GridState<TRow>["columns"] | undefined,
  defaults: ColumnLayoutDefaults,
): ColumnLayoutState<TRow> => {
  const widths: Record<string, number> = {};
  const hiddenIds = new Set(state?.hidden ?? []);
  const stateOrder = state?.order ?? [];
  const stateWidths = state?.widths ?? {};
  const statePinned = state?.pinned ?? {};

  // Derive widths: state.widths takes priority, then overlay/schema default, then defaults.defaultWidth.
  for (const col of normalized) {
    const fromState = stateWidths[col.id];
    widths[col.id] =
      (fromState === "auto" ? defaults.auto?.(col.id) : fromState) ??
      overlayWidth(col) ??
      defaults.defaultWidth;
  }

  // Order: respect state.order for ids present in it; append unknown normalized columns at the end.
  const knownIds = new Set(normalized.map((c) => c.id));
  const orderedIds: string[] = [];
  const seen = new Set<string>();
  for (const id of stateOrder) {
    if (knownIds.has(id) && !seen.has(id)) {
      orderedIds.push(id);
      seen.add(id);
    }
  }
  for (const col of normalized) {
    if (!seen.has(col.id)) {
      orderedIds.push(col.id);
      seen.add(col.id);
    }
  }

  const byId = new Map(normalized.map((c) => [c.id, c] as const));

  const visibleStart: NormalizedColumn<TRow>[] = [];
  const visibleMain: NormalizedColumn<TRow>[] = [];
  const visibleEnd: NormalizedColumn<TRow>[] = [];
  const hidden: NormalizedColumn<TRow>[] = [];

  for (const id of orderedIds) {
    const col = byId.get(id);
    if (!col) continue;
    if (hiddenIds.has(id)) {
      hidden.push(col);
      continue;
    }
    const pin = statePinned[id] ?? overlayPin(col);
    if (pin === "start") visibleStart.push(col);
    else if (pin === "end") visibleEnd.push(col);
    else visibleMain.push(col);
  }

  let totalWidth = 0;
  for (const col of [...visibleStart, ...visibleMain, ...visibleEnd]) {
    totalWidth += widths[col.id] ?? defaults.defaultWidth;
  }

  return { visibleStart, visibleMain, visibleEnd, hidden, widths, totalWidth };
};
