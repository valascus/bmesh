import type { GridApi, GridState, NormalizedColumn } from "@bmesh/core";
import type { LinkedGrids } from "./types";

export type LinkColumnsKey = "order" | "hidden" | "pinned" | "widths";

export interface LinkColumnsOptions {
  /**
   * Shared column ids; default: the ids every grid has, minus system columns. An id that some grid
   * does not have is never linked.
   */
  readonly columns?: readonly string[];
  /** Facets synced; default all four. */
  readonly keys?: readonly LinkColumnsKey[];
  /** On enable, which grid's state wins (default index 0). */
  readonly winner?: number;
  /** Where each grid's non-shared columns go after linking (default "after-shared"). */
  readonly unsharedPlacement?: "after-shared" | "keep";
}

type AnyGrid = GridApi<unknown>;
type Columns = GridState<unknown>["columns"];
type ColumnsPatch = { -readonly [K in keyof Columns]?: Columns[K] };

const ALL_KEYS: readonly LinkColumnsKey[] = ["order", "hidden", "pinned", "widths"];

/** The columns that changed, by facet. */
type Changes = { [K in LinkColumnsKey]?: readonly string[] };

const changesOf = (before: Columns, after: Columns, keys: readonly LinkColumnsKey[]): Changes => {
  const changes: Changes = {};
  const valueIn = {
    order: (columns: Columns, id: string) => columns.order.indexOf(id),
    widths: (columns: Columns, id: string) => columns.widths[id],
    hidden: (columns: Columns, id: string) => columns.hidden.includes(id),
    pinned: (columns: Columns, id: string) => columns.pinned[id],
  };
  const ids = [
    ...new Set(
      [before, after].flatMap(({ order, widths, hidden, pinned }) => [
        ...order,
        ...hidden,
        ...Object.keys(widths),
        ...Object.keys(pinned),
      ]),
    ),
  ];
  for (const key of keys) {
    const changed = ids.filter((id) => valueIn[key](before, id) !== valueIn[key](after, id));
    if (changed.length > 0) changes[key] = changed;
  }
  return changes;
};

const isSystem = (column: NormalizedColumn<unknown>): boolean =>
  column.kind === "schema"
    ? column.column.system === true
    : column.overlay.type === "actions" || column.overlay.type === "selection";

const isLockedVisible = (column: NormalizedColumn<unknown>): boolean =>
  column.kind === "schema" && column.column.lockVisible === true;

const idsOf = (
  api: AnyGrid,
  predicate: (column: NormalizedColumn<unknown>) => boolean = () => true,
): readonly string[] =>
  api
    .getNormalizedColumns()
    .filter(predicate)
    .map((column) => column.id);

/** The full order: ids missing from the state follow in column order, as in the layout. */
const orderOf = (api: AnyGrid, columns: Columns): readonly string[] => [
  ...new Set([...columns.order, ...idsOf(api)]),
];

/** `target` with the values of `ids` taken from `source`; `target` itself when nothing differs. */
const mergeRecord = <T>(
  target: Record<string, T>,
  source: Record<string, T>,
  ids: readonly string[],
): Record<string, T> => {
  const changed = ids.filter((id) => target[id] !== source[id]);
  if (changed.length === 0) return target;
  const next = { ...target };
  for (const id of changed) {
    const value = source[id];
    // A value cleared to the column default on one side is cleared on the other.
    if (value === undefined) delete next[id];
    else next[id] = value;
  }
  return next;
};

/** `api`'s order with its shared columns in the sequence of `shared`. */
const placeShared = (
  api: AnyGrid,
  order: readonly string[],
  shared: readonly string[],
  keep: boolean,
): readonly string[] => {
  const isShared = new Set(shared);
  if (keep) {
    let next = 0;
    return order.map((id) => (isShared.has(id) ? shared[next++]! : id));
  }
  // System columns stay at their edge (selection first, actions last).
  const system = new Set(idsOf(api, isSystem).filter((id) => !isShared.has(id)));
  const firstOther = order.findIndex((id) => !system.has(id));
  return [
    ...order.slice(0, firstOther),
    ...shared,
    ...order.filter((id) => !isShared.has(id) && !system.has(id)),
    ...order.slice(firstOther).filter((id) => system.has(id)),
  ];
};

/**
 * Links the column layout of N grids. A committed column change (`columnsChange` with origin
 * `user` or `api`) of a shared column is copied to the other grids with origin `link`; a `link`
 * change is never copied again, so there is no echo. A change of several facets (`applyViewState`) is
 * copied as one. The last editor wins.
 *
 * Sort, filters, search, groupBy, selection, expansion, density and vertical scroll are never
 * linked, and nothing here fetches. Returns `unlink()`; the grids keep their state and diverge.
 */
export const linkColumns = <TRows extends readonly unknown[]>(
  apis: LinkedGrids<TRows>,
  options: LinkColumnsOptions = {},
): (() => void) => {
  // Only row-type-agnostic members are used below.
  const grids = [...new Set(apis as unknown as readonly AnyGrid[])];
  const keys = options.keys ?? ALL_KEYS;
  const keep = options.unsharedPlacement === "keep";
  const winner = grids[options.winner ?? 0];
  if (grids.length < 2 || winner === undefined) return () => {};

  /** Read on every change: an adapter swap or new overlays can change the columns. */
  const sharedIds = (): ReadonlySet<string> => {
    const known = grids.map((api) => new Set(idsOf(api)));
    const system = new Set(grids.flatMap((api) => idsOf(api, isSystem)));
    const candidates = options.columns ?? [...known[0]!].filter((id) => !system.has(id));
    return new Set(candidates.filter((id) => known.every((ids) => ids.has(id))));
  };

  /** The columns of each grid as of the last copy. */
  const seen = new Map<AnyGrid, Columns>();

  /** Copies from one grid to the others: all of `keys`, or only the columns that changed. */
  const spread = (source: AnyGrid, changes?: Changes): void => {
    const shared = sharedIds();
    if (shared.size === 0) return;
    const from = source.getState().columns;
    const sharedOrder = orderOf(source, from).filter((id) => shared.has(id));
    const facets = changes ? keys.filter((key) => changes[key]) : keys;
    const idsFor = (key: LinkColumnsKey): readonly string[] =>
      changes?.[key]?.filter((id) => shared.has(id)) ?? sharedOrder;

    for (const target of grids) {
      const to = target.getState().columns;
      const patch: ColumnsPatch = {};
      if (facets.includes("order")) {
        // The source too: an unshared column moved in among the shared ones goes back after them.
        const current = orderOf(target, to);
        const order = placeShared(target, current, sharedOrder, keep);
        if (order.some((id, index) => id !== current[index])) patch.order = order;
      }
      if (target !== source) {
        if (facets.includes("widths")) {
          const widths = mergeRecord(to.widths, from.widths, idsFor("widths"));
          if (widths !== to.widths) patch.widths = widths;
        }
        if (facets.includes("pinned")) {
          const pinned = mergeRecord(to.pinned, from.pinned, idsFor("pinned"));
          if (pinned !== to.pinned) patch.pinned = pinned;
        }
        if (facets.includes("hidden")) {
          const locked = idsOf(target, isLockedVisible);
          const ids = idsFor("hidden");
          const show = ids.filter((id) => !from.hidden.includes(id) && to.hidden.includes(id));
          const hide = ids.filter(
            (id) => from.hidden.includes(id) && !to.hidden.includes(id) && !locked.includes(id),
          );
          if (show.length + hide.length > 0) {
            patch.hidden = [...to.hidden.filter((id) => !show.includes(id)), ...hide];
          }
        }
      }
      if (Object.keys(patch).length === 0) continue;
      const result = target.applyColumnState(patch, { origin: "link" });
      if (!result.ok && patch.hidden !== undefined) {
        // It would leave the target without a visible column: it keeps its own visibility.
        const { hidden: _hidden, ...rest } = patch;
        if (Object.keys(rest).length > 0) target.applyColumnState(rest, { origin: "link" });
      }
    }
  };

  spread(winner);
  for (const api of grids) seen.set(api, api.getState().columns);
  const unsubscribes = grids.map((api) =>
    api.events.columnsChange.subscribe(({ origin }) => {
      const before = seen.get(api)!;
      const after = api.getState().columns;
      seen.set(api, after);
      // One event for each facet, but the state has them all with the first.
      if (origin === "link" || before === after) return;
      const changes = changesOf(before, after, keys);
      if (Object.keys(changes).length === 0) return;
      spread(api, changes); // each copy tells `seen` with an event of its own
    }),
  );
  return () => {
    for (const unsubscribe of unsubscribes) unsubscribe();
  };
};
