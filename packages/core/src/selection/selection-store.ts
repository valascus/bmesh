/**
 * SelectionStore (master plan §7.1, §8.4): the grid's scoped selection (`sel.ts`), its policy on a
 * query change, the rows of its ids (INV-8), pruning, re-pathing and the honest count (INV-7).
 *
 * It is a model that `createGrid` receives (`selection: scopedSelection()`), so a grid that selects
 * nothing does not bundle it. A toggle issues no request and publishes one snapshot. Two requests are
 * its own: `count-selection`, when the count is not exact after the data or the query changed
 * (§8.4.6), and `resolve-paths`, for ticked ids whose rows were never loaded when the grouping
 * changes (§8.4.4b).
 */
import { err, gridError, ok, type AdapterResult } from "../adapter/errors";
import type { ExportRequest } from "../adapter/export-request";
import type { GroupClause } from "../adapter/query";
import type { Precision } from "../adapter/selection-filter";
import type { QueryFacet } from "../diagnostics/fetch-reason";
import { pageRange } from "../fetch/cursor-walk";
import type { GridFetchScheduler } from "../fetch/fetch-scheduler";
import type { SelectionChangeEvent } from "../grid/events";
import type { GridSnapshot } from "../grid/grid-snapshot";
import { filtersCanonicallyEqual, selectionsEqual } from "../grid/internal/equality";
import type {
  GridContext,
  QueryController,
  SelectionStore,
  TaskScope,
} from "../grid/internal/seams";
import type { GroupTreeController } from "../group-tree/group-tree-controller";
import { encodePathKey, ROOT_PATH_KEY, type PathKey } from "../group-tree/path-key";
import type { LivePatch } from "../live/patch";
import type { LegacyProjection } from "../projection/projection";
import {
  count as countOf,
  deserialize,
  empty,
  fromIds,
  isSelected,
  library,
  needsMaterialisation,
  onQueryChange,
  refreshCounts,
  removeIds,
  repathIds,
  selectAll,
  serialize,
  setIds,
  toFilter,
  type QueryScope,
  type Selection,
  type SelectionDroppedPart,
  type SelectionPolicy,
  type SerializedSelection,
} from "./sel";
import type { GridStateSelection } from "./selection";
import { registerSelectionHost } from "./selection-host";

/** Delay before the requests of the selection (§8.4.6). */
const ASK_DELAY_MS = 150;
/** Ids per `aux:resolve-paths` request (the server `maxIdIn`). */
const IDS_PER_REQUEST = 500;

type Source = SelectionChangeEvent<unknown>["source"];

export interface SelectionCount {
  readonly value: number;
  readonly precision: Precision;
}

/** Options of `api.selectRows`. */
export interface SelectRowsOptions {
  /** Clears the selection first (one change event). */
  readonly replace?: boolean;
  /** The Shift-range anchor afterwards. Default: the last id. */
  readonly anchorId?: string;
}

/** The modules of the grid that the selection reads. */
export interface SelectionStoreDeps<TRow> {
  readonly ctx: GridContext<TRow>;
  readonly store: {
    getSnapshot(): GridSnapshot<TRow>;
    update(updater: (prev: GridSnapshot<TRow>) => GridSnapshot<TRow>): void;
    mutate(mutator: (snapshot: GridSnapshot<TRow>) => void): void;
  };
  readonly query: Pick<QueryController<TRow>, "committed" | "flush" | "isGrouped" | "rowKey">;
  readonly fetch: Pick<
    GridFetchScheduler<TRow>,
    "aux" | "cache" | "groupedTotal" | "isOutdated" | "matches"
  >;
  readonly groupTree: Pick<GroupTreeController<TRow>, "isListed" | "renderRow" | "tree">;
  readonly projection: Pick<LegacyProjection<TRow>, "row" | "renderRow">;
  readonly tasks: TaskScope;
  /** `lifecycle` error unless the grid is running. */
  guard(operation: string): AdapterResult<void> | undefined;
  isDestroyed(): boolean;
}

export interface ScopedSelectionStore<TRow> extends SelectionStore<TRow> {
  /** The grid runs (again): reads what it could not read, or may have missed, while it did not. */
  start(): void;
  /** The JSON form for `getState()`. */
  save(): SerializedSelection;
  /** `refresh` / `invalidate`: counts are not exact until something was read again. */
  countsStale(): void;
  /** Rows of the view that a request returned. */
  noteRows(rows: readonly TRow[]): void;
  notePatch(patch: LivePatch<TRow>): void;
  /** The groups of `scope` that a request returned: re-reads the rule counts (E-68). */
  noteGroups(scope: PathKey, groups: readonly PathKey[]): void;
  /**
   * The query changed in `facets`: the policy decides what stays selected; with `saved`, that selection
   * takes its place. Nothing is published: call the result once the new query is.
   */
  change(facets: readonly QueryFacet[], saved?: GridStateSelection<TRow>): () => void;
  /** The selection part of an export request. */
  exportPayload(): AdapterResult<Pick<ExportRequest<TRow>, "selection" | "selectionFilter">>;
}

const createSelectionStore = <TRow>(
  deps: SelectionStoreDeps<TRow>,
  initialPolicy: Partial<SelectionPolicy>,
): ScopedSelectionStore<TRow> => {
  const { ctx, store, query, fetch, groupTree, projection } = deps;
  const { events } = ctx;
  let policy: SelectionPolicy = { ...library, ...initialPolicy };
  /** Rows of the include and exclude ids (`selectedRows`, `exceptionRows`); never evicted. */
  const rows = new Map<string, TRow>();
  /** Counts refreshes, answers and patches: what was asked before the last one may be out of date. */
  let changes = 0;
  /** The generation of the data: rule counts and running counts of an earlier one are out of date. */
  let version = 0;
  /** The ids that this generation showed to be where the selection has them. */
  const seen = new Set<string>();
  /** The leaf count of a grouped view is older than this generation. */
  let rootStale = false;
  /** A `group-update` came: an answer on its way may have counted before it. */
  let regrown = false;
  /** The server's count of exactly this selection. */
  let recount: { readonly selection: Selection<TRow>; readonly value: number } | undefined;
  let requests = new AbortController();
  /** The requests of this signal are on their way. */
  let asking: AbortSignal | undefined;
  let cancelTimer: (() => void) | undefined;

  const get = (): Selection<TRow> => store.getSnapshot().selection;
  const has = (id: string, { include, exclude } = get()): boolean =>
    include.has(id) || exclude.has(id);
  const scopeNow = (): QueryScope<TRow> => {
    const { filter } = query.committed();
    return filter === undefined ? {} : { filter };
  };
  const groupByNow = (): readonly string[] =>
    (query.committed().groupBy ?? []).map((clause: GroupClause<TRow>) => String(clause.field));
  const regrouped = (s: Selection<TRow>, groupBy = groupByNow()): boolean =>
    JSON.stringify(s.groupBy) !== JSON.stringify(groupBy);
  const none = (): Selection<TRow> => empty(scopeNow(), groupByNow());

  // ─── Paths and rows ──────────────────────────────────────────────────────────
  const pathOfRow = (row: TRow): PathKey => {
    const normalise = ctx.adapter().normaliseGroupKey;
    return encodePathKey(
      groupByNow().map((field) => {
        const value = (row as Record<string, unknown>)[field];
        return { field, value: normalise ? normalise(field, value) : value };
      }),
    );
  };
  /** The group of a row; `null` when nothing tells. */
  const pathOf = (id: string): PathKey | null => {
    const listed = query.isGrouped() ? groupTree.tree().slotOfRow(id)?.scope : undefined;
    if (listed !== undefined) return listed;
    const row = rows.get(id) ?? projection.row(id);
    return row === undefined ? null : pathOfRow(row);
  };
  /** Lines under a row are not rows of the query: never selected (D-25). */
  const isRow = (id: string): boolean => projection.renderRow(id)?.kind !== "child";
  /** The view holds this row, in a block that is up to date. */
  const isFresh = (id: string): boolean =>
    !fetch.isOutdated() &&
    (query.isGrouped() ? groupTree.tree().cache : fetch.cache)
      .locate(id)
      .some(({ block }) => block.state === "ready" && block.key.queryKey === query.rowKey());
  /** Captures the rows of new ids and forgets what is known of dropped ones. */
  const retain = (): void => {
    const selection = get();
    for (const known of [rows, seen]) {
      for (const id of known.keys()) if (!has(id, selection)) known.delete(id);
    }
    for (const ids of [selection.include, selection.exclude]) {
      for (const id of ids.keys()) {
        if (!seen.has(id) && isFresh(id)) seen.add(id);
        // Live patches change the loaded rows of flat views only: those of a grouped one may be old.
        const row = query.isGrouped() ? seen.has(id) && projection.row(id) : fetch.cache.row(id);
        if (row && !rows.has(id)) rows.set(id, row);
      }
    }
  };
  /** Rows of a request outside the view, sent at `since`: they never replace newer ones. */
  const noteAux = (answer: readonly TRow[], since: number): void => {
    if (changes !== since) return;
    for (const row of answer) if (has(ctx.getRowId(row))) rows.set(ctx.getRowId(row), row);
  };

  /** The same rows are selected, described anew: no event, and the next publication shows it. */
  const amend = (next: Selection<TRow>): void => {
    const current = get();
    if (next === current) return;
    if (recount?.selection === current) recount = { ...recount, selection: next };
    store.mutate((s) => void (s.selection = next));
  };
  /** Records where ids are now: a row may have moved to another group. */
  const place = (found: readonly (readonly [string, PathKey | null])[]): void => {
    const { include, exclude } = get();
    const moved = found.filter(
      ([id, path]) => path !== null && path !== (include.get(id) ?? exclude.get(id)),
    );
    if (moved.length === 0) return;
    amend(repathIds(get(), new Map(moved)));
    retain();
  };

  // ─── Count (INV-7) ───────────────────────────────────────────────────────────
  const count = (): SelectionCount => {
    const selection = get();
    if (recount?.selection === selection) return { value: recount.value, precision: "exact" };
    const { totalCount } = ctx.capabilities();
    const { count: rowCount, sure } = query.isGrouped()
      ? { count: fetch.groupedTotal(), sure: !rootStale }
      : fetch.matches();
    const total = totalCount === "none" ? null : (rowCount ?? null);
    const result = countOf(selection, total, version);
    const { base, include, exclude } = selection;
    const exact =
      !needsMaterialisation(selection) ||
      (totalCount === "exact" &&
        (base === "none" || (sure && !fetch.isOutdated())) &&
        seen.size === include.size + exclude.size);
    return exact || result.precision !== "exact" ? result : { ...result, precision: "approximate" };
  };

  // ─── Requests ────────────────────────────────────────────────────────────────
  const restartRequests = (): void => {
    requests.abort();
    requests = new AbortController();
  };
  const setResolving = (on: boolean): void => {
    const selectionResolving = on || undefined;
    if (store.getSnapshot().selectionResolving === selectionResolving) return;
    store.update((s) => ({ ...s, selectionResolving }));
  };
  /** The ids whose group nothing tells. */
  const unplaced = (): readonly string[] => {
    const { groupBy, include, exclude } = get();
    return [...include, ...exclude].flatMap(([id, path]) =>
      path === null && groupBy.length > 0 && !rows.has(id) ? [id] : [],
    );
  };
  const resolvePaths = async (signal: AbortSignal): Promise<void> => {
    const adapter = ctx.adapter();
    let ids = unplaced();
    while (ids.length > 0) {
      const page = ids.slice(0, IDS_PER_REQUEST);
      const since = changes;
      const range = pageRange(adapter.capabilities, 0, page.length);
      const answer = await fetch.aux("resolve-paths", "aux", signal, (s, reason) =>
        adapter.getRows({ filter: { kind: "id-in", ids: page }, range }, { signal: s, reason }),
      );
      // Still unknown: asked again when something lands, or when the grid starts again.
      if (signal.aborted || !answer.ok || answer.value.kind !== "flat") return;
      const { rows: found, totalCount = 0 } = answer.value;
      noteAux(found, since);
      place(found.map((row) => [ctx.getRowId(row), pathOfRow(row)]));
      // A server may answer with less than it was asked for; what it does not count is gone.
      const cutShort = found.length > 0 && found.length < totalCount;
      ids = cutShort ? unplaced() : ids.slice(IDS_PER_REQUEST);
    }
    setResolving(false);
  };
  const readCount = async (signal: AbortSignal): Promise<void> => {
    const selection = get();
    const adapter = ctx.adapter();
    if (!adapter.countSelection || count().precision === "exact") return;
    const at = version;
    const answer = await fetch.aux("count-selection", "aux", signal, (s) =>
      adapter.countSelection!({ filter: toFilter(selection), signal: s }),
    );
    if (signal.aborted || !answer.ok) return;
    if (at !== version || !selectionsEqual(selection, get())) {
      ask();
      return;
    }
    recount = { selection: get(), value: answer.value };
    store.update((s) => ({ ...s }));
  };
  /** Finds the groups of ids that are not loaded; group checkboxes wait for them (§8.4.4b). */
  const placeAll = (): void => {
    setResolving(unplaced().length > 0);
    ask();
  };
  /** Reads what nothing in the view tells, after a short delay: missing groups, an exact count. */
  const ask = (): void => {
    cancelTimer?.();
    const { selectionResolving, selection } = store.getSnapshot();
    if (!selectionResolving && !needsMaterialisation(selection)) return;
    cancelTimer = deps.tasks.after(ASK_DELAY_MS, async () => {
      const { signal } = requests;
      if (!ctx.isLive() || asking === signal) return;
      asking = signal;
      if (store.getSnapshot().selectionResolving) await resolvePaths(signal);
      if (!signal.aborted) await readCount(signal);
      if (asking === signal) asking = undefined;
    });
  };
  /** Rows may have come, gone or changed groups: what was counted no longer holds. */
  const outdate = (): void => {
    changes += 1;
    version += 1;
    recount = undefined;
    rootStale = true;
    regrown = false;
  };

  // ─── Writing ─────────────────────────────────────────────────────────────────
  /** `known`: the view shows every row that changes. */
  const write = (
    next: Selection<TRow>,
    source: Source,
    selectionAnchorId = store.getSnapshot().selectionAnchorId,
    known = false,
  ): void => {
    const { selection: previous, selectionAnchorId: anchored } = store.getSnapshot();
    const same = selectionsEqual(previous, next);
    if (same && selectionAnchorId === anchored) return;
    // Before the publication, so that its listeners read it.
    if (!same && known && recount?.selection === previous) {
      // The server's count moves with the rows; the same total on both sides cancels out.
      const size = (s: Selection<TRow>): number => countOf(s, 2 ** 52, 0).value;
      recount = { selection: next, value: recount.value + size(next) - size(previous) };
    }
    store.update((s) => ({ ...s, selection: same ? previous : next, selectionAnchorId }));
    if (same) return;
    retain();
    events.selectionChange.emit({ selection: next, previousSelection: previous, source });
  };
  const forgetAnchor = (): void => store.mutate((s) => void (s.selectionAnchorId = undefined));

  const setRows = (all: readonly string[], on: boolean, o: SelectRowsOptions = {}): void => {
    const ids = all.filter(isRow);
    if (deps.isDestroyed() || (ids.length === 0 && !o.replace)) return;
    if (ids.length === 0) forgetAnchor();
    const refs = ids.map((id) => ({ id, parent: pathOf(id) }));
    const from = o.replace ? none() : get();
    write(
      setIds(from, refs, on),
      "api",
      o.anchorId ?? ids.at(-1),
      !o.replace && ids.every(isFresh),
    );
    if (refs.some(({ parent }) => parent === null)) placeAll();
  };

  const destroyed = (): AdapterResult<void> =>
    err(gridError("lifecycle", "Grid has been destroyed."));
  const invalid = (message: string): AdapterResult<never> => err(gridError("validation", message));

  /** Under the committed scope, with the paths the grid knows. */
  const rehome = (s: Selection<TRow>): Selection<TRow> => {
    const groupBy = groupByNow();
    const all = regrouped(s, groupBy);
    const paths = [...s.include, ...s.exclude].flatMap(([id, path]) =>
      path === null || all ? [[id, pathOf(id)] as const] : [],
    );
    return repathIds({ ...s, scope: scopeNow(), groupBy }, new Map(paths));
  };

  /** A saved selection under the committed query; `cleared` when it could not be kept. */
  const restore = (raw: GridStateSelection<TRow>) => {
    let next = none();
    let described = false;
    if (!("kind" in raw)) {
      const parsed = deserialize(raw, next.scope);
      described = !parsed.ok || needsMaterialisation(parsed.value);
      if (parsed.ok) next = parsed.value;
      if (next.rules.size > 0 && regrouped(next)) next = fromIds(next.include.keys());
      // Counts of another session say nothing about this one.
      const rules = [...next.rules].map(([k, r]) => [k, { ...r, dataVersion: -1 }] as const);
      next = { ...next, rules: new Map(rules) };
    } else if (raw.kind === "explicit") next = fromIds(raw.rowIds);
    else {
      described = true;
      if (filtersCanonicallyEqual(raw.scope.filter, next.scope.filter)) {
        next = { ...selectAll(next), exclude: fromIds(raw.excludedRowIds).include };
      }
    }
    if (next.base === "all" && !ctx.capabilities().selectAllAcrossPages) next = none();
    const dropped: readonly SelectionDroppedPart[] = [];
    const selection = rehome(next);
    return { selection, dropped, cleared: described && !needsMaterialisation(selection) };
  };

  const self: ScopedSelectionStore<TRow> = {
    save: () => serialize(get()),
    start() {
      restartRequests();
      // No patch was heard while the grid did not run: what lands now tells.
      if (ctx.adapter().subscribe) self.countsStale();
      ask();
    },
    countsStale() {
      outdate();
      seen.clear();
      ask();
    },
    noteRows(landed) {
      changes += 1;
      const selection = get();
      const ours = landed.filter((row) => has(ctx.getRowId(row), selection));
      for (const row of ours) {
        rows.set(ctx.getRowId(row), row);
        seen.add(ctx.getRowId(row));
      }
      place(ours.map(ctx.getRowId).map((id) => [id, pathOf(id)]));
      ask();
    },
    noteGroups(scope, groups) {
      if (fetch.isOutdated() || regrown) return;
      if (scope === ROOT_PATH_KEY) rootStale = false;
      const { rules } = get();
      amend(
        refreshCounts(
          get(),
          groups.flatMap((pathKey) =>
            rules.has(pathKey)
              ? [{ pathKey, ...groupTree.tree().countsOf(pathKey)!, dataVersion: version }]
              : [],
          ),
        ),
      );
      ask();
    },
    notePatch(patch) {
      changes += 1;
      const selection = get();
      if (patch.kind === "group-update") {
        const { pathKey, rowCount } = patch;
        if (rowCount === undefined) return;
        // The groups above and below it may have other counts too, and nobody told.
        self.countsStale();
        regrown = true;
        amend(refreshCounts(selection, [{ pathKey, rowCount, dataVersion: version }]));
        return;
      }
      const { rowId, kind } = patch;
      if (kind === "row-insert" || kind === "row-delete") {
        outdate();
        if (!query.isGrouped()) ask();
      }
      if (kind === "row-delete") {
        if (store.getSnapshot().selectionAnchorId === rowId) forgetAnchor();
        if (has(rowId)) write(removeIds(selection, [rowId]), "patch");
      } else if (kind !== "row-move" && has(rowId)) {
        const before = rows.get(rowId);
        const row =
          kind !== "cell-update"
            ? patch.row
            : before && ({ ...before, [patch.field]: patch.value } as TRow);
        if (row === undefined) return;
        rows.set(rowId, row);
        place([[rowId, pathOfRow(row)]]);
      }
    },
    onQueryCommitted: ({ facets }) => self.change(facets)(),
    change(facets, saved) {
      const previous = get();
      const restored = saved && restore(saved);
      const { selection, dropped } =
        restored ??
        onQueryChange(previous, facets, scopeNow(), groupByNow(), policy, (id) => {
          const row = rows.get(id);
          return row === undefined ? "pending" : pathOfRow(row);
        });
      const narrowed = dropped.some((part) => part !== "range");
      const scoped =
        restored !== undefined ||
        facets.some((facet) => facet === "filter" || facet === "search" || facet === "params");
      const changed = restored
        ? !selectionsEqual(previous, selection)
        : narrowed || (scoped && needsMaterialisation(previous));
      if (changed) store.mutate((s) => void (s.selection = selection));
      else amend(selection);
      if (scoped) outdate();
      const moved = regrouped(previous);
      restartRequests();
      return () => {
        retain();
        if (changed) {
          const source = saved && !restored?.cleared ? "state" : "view-change";
          events.selectionChange.emit({ selection, previousSelection: previous, source });
        }
        if (narrowed && !restored) events.selectionNarrowed.emit({ dropped });
        // An id that did not resolve is not asked for again before the grouping changes.
        const { selectionResolving } = store.getSnapshot();
        if (restored || moved || selectionResolving) placeAll();
        else ask();
      };
    },
    exportPayload() {
      const selection = get();
      const { base, rules, include, exclude } = selection;
      if (!needsMaterialisation(selection)) {
        return ok({ selection: { kind: "explicit", rowIds: [...include.keys()] } });
      }
      if (base === "all" && rules.size + include.size === 0) {
        return ok({ selection: { kind: "all-matching", excludedRowIds: [...exclude.keys()] } });
      }
      return ctx.capabilities().exportSelectionFilter
        ? ok({ selectionFilter: toFilter(selection) })
        : invalid("Adapter cannot export a selection that contains whole groups.");
    },
    api: {
      getSelection: () => get(),
      getSelectionCount: count,
      isRowSelected(id) {
        const selection = get();
        const path = selection.rules.size > 0 ? pathOf(id) : null;
        return isSelected(selection, id, path) && isRow(id);
      },
      getSelectedRows() {
        const ids = [...get().include.keys()];
        return {
          rows: ids.map((id) => rows.get(id)).filter((row) => row !== undefined),
          missingIds: ids.filter((id) => !rows.has(id)),
        };
      },
      setSelection(next) {
        if (deps.isDestroyed()) return destroyed();
        if (needsMaterialisation(next)) {
          // The scope must match the query the caller sees: a pending debounced filter commits.
          query.flush();
          if (next.base === "all" && !ctx.capabilities().selectAllAcrossPages) {
            return invalid("Adapter does not support selecting all rows across pages.");
          }
          if (
            !filtersCanonicallyEqual(next.scope.filter, scopeNow().filter) ||
            (next.rules.size > 0 && regrouped(next))
          ) {
            return invalid("The selection must be described under the active filter and groupBy.");
          }
        }
        const lines = [...next.include.keys()].filter((id) => !isRow(id));
        write(rehome(lines.length > 0 ? removeIds(next, lines) : next), "api");
        placeAll();
        return ok(undefined);
      },
      selectAllMatching() {
        if (!deps.isDestroyed()) query.flush();
        return self.api.setSelection(selectAll(none()));
      },
      setSelectionPolicy(next) {
        if (deps.isDestroyed()) return destroyed();
        policy = { ...policy, ...next };
        return ok(undefined);
      },
      getSelectionPolicy: () => policy,
      selectRows: (ids, o) => setRows(ids, true, o),
      deselectRows: (ids) => setRows(ids, false),
      clearSelection() {
        self.api.selectRows([], { replace: true });
      },
    },
  };
  registerSelectionHost(self.api, {
    ...deps,
    row: (id) => rows.get(id),
    noteAux,
    changes: () => changes,
    version: () => version,
  });
  return self;
};

/** The row-selection model of a grid; made by {@link scopedSelection}. */
export interface SelectionModel {
  /** @internal */
  create<TRow>(deps: SelectionStoreDeps<TRow>): ScopedSelectionStore<TRow>;
}

/**
 * Row selection for `createGrid({ selection })` (master plan §7.1): ids, select-all with exceptions
 * and whole groups, over loaded and unloaded rows. `policy` says what a query change, a Shift-range
 * and a click on a partial group do; missing members use `Sel.policies.library`. `useGridApi`
 * passes a model by itself.
 */
export const scopedSelection = (policy: Partial<SelectionPolicy> = {}): SelectionModel => ({
  create: (deps) => createSelectionStore(deps, policy),
});
