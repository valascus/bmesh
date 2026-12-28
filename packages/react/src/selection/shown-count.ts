import { canSelectAllMatching, type GridApi, type GridSnapshot, type Selection } from "@bmesh/core";

/** Select-all, and nothing was unticked since: only then "all matching rows" is true. */
export const isWholeMatch = <TRow>({ base, exclude, rules }: Selection<TRow>): boolean =>
  base === "all" && exclude.size + rules.size === 0;

export interface ShownCount {
  /** `undefined` when the number is not known: show or say no number then. */
  readonly count: number | undefined;
  readonly precision: "exact" | "approximate" | "none";
}

/**
 * The number of selected rows as it may be shown (INV-7). A ticked group that the server does not
 * count (E-67) is missing from the number, so there is none to show. A component that calls it while it
 * renders passes the snapshot it renders: the React Compiler keeps what depends on `api` alone.
 */
export const shownCount = <TRow>(
  api: GridApi<TRow>,
  { selection }: Pick<GridSnapshot<TRow>, "selection"> = api.getSnapshot(),
): ShownCount => {
  const { value, precision } = api.getSelectionCount();
  if (precision === "exact") return { count: value, precision };
  const uncounted = [...selection.rules.values()].some((rule) => rule.count === null);
  return precision === "unknown" || uncounted
    ? { count: undefined, precision: "none" }
    : { count: value, precision };
};

/**
 * The adapter can select every matching row, and not now: during a search of its own, or with params, which
 * a select-all cannot carry. "Select all" then takes the loaded rows, and has to say so (INV-4).
 */
export const takesLoadedOnly = <TRow>(api: GridApi<TRow>): boolean =>
  api.getCapabilities().selectAllAcrossPages && !canSelectAllMatching(api).ok;

/** The grids whose "select all" is at work and takes the loaded rows only: its change says so. */
export const takingLoaded = /* @__PURE__ */ new WeakSet<object>();

/**
 * Runs `select`, a "select all" of the `count` loaded rows. Where the adapter has more and could select them
 * at another time, what hears the change of the selection says that they are left out.
 */
export const selectLoadedOnly = <TRow>(
  api: GridApi<TRow>,
  count: number,
  select: () => void,
): void => {
  const { totalCount = Infinity } = api.getSnapshot();
  if (api.getCapabilities().selectAllAcrossPages && totalCount > count) takingLoaded.add(api);
  select();
  takingLoaded.delete(api);
};
