import type { GridState } from "./grid-state";
import type { ColumnOverlay, NormalizedColumn } from "./column-overlay";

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
  /** Columns that show although the view hides them. */
  forced?: readonly string[] | undefined;
}

/** What a column says of its own layout: its overlay first, then its definition. */
const ownLayout = <TRow, K extends "width" | "pinned" | "hidden">(
  col: NormalizedColumn<TRow>,
  key: K,
): ColumnOverlay<TRow>[K] | undefined =>
  col.overlay?.[key] ??
  (col.kind === "schema" ? (col.column as Pick<ColumnOverlay<TRow>, K>)[key] : undefined);

/** The columns as they are defined: in their order, and hidden where they say so. */
export const defaultColumnsState = <TRow>(
  normalized: readonly NormalizedColumn<TRow>[],
): GridState<TRow>["columns"] => ({
  order: normalized.map(({ id }) => id),
  widths: {},
  hidden: normalized.filter((col) => ownLayout(col, "hidden")).map(({ id }) => id),
  pinned: {},
});

/**
 * `state` for these columns: one that it does not name, in `order` or `hidden`, is hidden when its
 * definition says so. The same object when there is none. `isKnown`: columns that stay as they are.
 */
export const withHiddenDefaults = <
  TRow,
  S extends Pick<GridState<TRow>["columns"], "order" | "hidden">,
>(
  state: S,
  normalized: readonly NormalizedColumn<TRow>[],
  isKnown?: (id: string) => boolean,
): S => {
  const { order = [], hidden = [] } = state;
  const first = defaultColumnsState(normalized);
  const added = first.hidden.filter(
    (id) => !order.includes(id) && !hidden.includes(id) && !isKnown?.(id),
  );
  if (added.length === 0) return state;
  // Named from now on, so that a column the user shows is not hidden again.
  return {
    ...state,
    order: [...new Set([...order, ...first.order])],
    hidden: [...hidden, ...added],
  };
};

export const computeColumnLayout = <TRow>(
  normalized: readonly NormalizedColumn<TRow>[],
  state: GridState<TRow>["columns"] | undefined,
  defaults: ColumnLayoutDefaults,
): ColumnLayoutState<TRow> => {
  const widths: Record<string, number> = {};
  const hiddenIds = new Set(state?.hidden);
  for (const id of defaults.forced ?? []) hiddenIds.delete(id);
  const stateWidths = state?.widths ?? {};
  const statePinned = state?.pinned ?? {};

  // Derive widths: state.widths takes priority, then overlay/schema default, then defaults.defaultWidth.
  for (const col of normalized) {
    const fromState = stateWidths[col.id];
    widths[col.id] =
      (fromState === "auto" ? defaults.auto?.(col.id) : fromState) ??
      ownLayout(col, "width") ??
      defaults.defaultWidth;
  }

  const byId = new Map(normalized.map((c) => [c.id, c] as const));

  const visibleStart: NormalizedColumn<TRow>[] = [];
  const visibleMain: NormalizedColumn<TRow>[] = [];
  const visibleEnd: NormalizedColumn<TRow>[] = [];
  const hidden: NormalizedColumn<TRow>[] = [];

  // Order: respect state.order for ids present in it; append unknown normalized columns at the end.
  for (const id of new Set([...(state?.order ?? []), ...byId.keys()])) {
    const col = byId.get(id);
    if (!col) continue;
    if (hiddenIds.has(id)) {
      hidden.push(col);
      continue;
    }
    const pin = statePinned[id] ?? ownLayout(col, "pinned");
    const pane = pin === "start" ? visibleStart : pin === "end" ? visibleEnd : visibleMain;
    // The checkboxes come first, whatever the order says (R-PRO-20).
    if (col.overlay?.type === "selection") pane.unshift(col);
    else pane.push(col);
  }

  let totalWidth = 0;
  for (const col of [...visibleStart, ...visibleMain, ...visibleEnd]) {
    totalWidth += widths[col.id] ?? defaults.defaultWidth;
  }

  return { visibleStart, visibleMain, visibleEnd, hidden, widths, totalWidth };
};
