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
import type { GroupClause, Range } from "../adapter/query";
import type { Precision } from "../adapter/selection-filter";
import type { QueryFacet } from "../diagnostics/fetch-reason";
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
import {
  encodePathKey,
  isSameOrAncestorKey,
  ROOT_PATH_KEY,
  type PathKey,
} from "../group-tree/path-key";
import type { LivePatch } from "../live/patch";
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
  type GroupRule,
  type QueryScope,
  type Selection,
  type SelectionDroppedPart,
  type SelectionPolicy,
  type SerializedSelection,
} from "./sel";
import type { GridStateSelection } from "./selection";
import { registerSelectionHost } from "./selection-host";

/** Delay before the exact re-count (§8.4.6). */
const RECOUNT_DELAY_MS = 150;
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
  readonly groupTree: Pick<GroupTreeController<TRow>, "isListed" | "nodeOf" | "tree">;
  readonly projection: { row(rowId: string): TRow | undefined };
  readonly tasks: TaskScope;
  /** `lifecycle` error unless the grid is running. */
  guard(operation: string): AdapterResult<void> | undefined;
  isDestroyed(): boolean;
}

/** What a query change did to the selection. */
export interface SelectionRescope<TRow> {
  readonly selection: Selection<TRow>;
  /** The selected rows changed (not only their scope or paths). */
  readonly changed: boolean;
  /** The filter, search or params changed: another set of rows is counted. */
  readonly scoped: boolean;
  readonly dropped: readonly SelectionDroppedPart[];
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
  /** Pure: the selection after the committed query changed in `facets`. */
  rescope(facets: readonly QueryFacet[]): SelectionRescope<TRow>;
  /** Pure: a saved selection under the committed query; `cleared` when it could not be kept. */
  restore(raw: GridStateSelection<TRow>): { selection: Selection<TRow>; cleared: boolean };
  /** After the caller published a selection (applyState): events, rows and follow-up requests. */
  adopted(previous: Selection<TRow>, source: Source, rescope?: SelectionRescope<TRow>): void;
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
  /** When a retained row was last read or patched, in `changes`: an older answer never replaces it. */
  const touched = new Map<string, number>();
  let changes = 0;
  /** The generation of the data: rule counts and running counts of an earlier one are out of date. */
  let version = 0;
  /** The ids that this generation showed to be where the selection has them. */
  const seen = new Set<string>();
  /** The leaf count of a grouped view is older than this generation. */
  let rootStale = false;
  /** Ask for a count, if one is still needed, once the refresh is answered. */
  let owed = false;
  /** The server's count of exactly this selection. */
  let recount: { readonly selection: Selection<TRow>; readonly value: number } | undefined;
  let requests = new AbortController();
  let counting: AbortSignal | undefined;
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
  const rowOf = (id: string): TRow | undefined => rows.get(id) ?? projection.row(id);
  /** The group of a row; `null` when nothing tells. */
  const pathOf = (id: string): PathKey | null => {
    const listed = query.isGrouped() ? groupTree.tree().slotOfRow(id)?.scope : undefined;
    if (listed !== undefined) return listed;
    const row = rowOf(id);
    return row === undefined ? null : pathOfRow(row);
  };
  /** The view holds this row, in a block that is up to date. */
  const isFresh = (id: string): boolean =>
    !fetch.isOutdated() &&
    (query.isGrouped() ? groupTree.tree().cache : fetch.cache)
      .locate(id)
      .some(({ block }) => block.state === "ready" && block.key.queryKey === query.rowKey());
  /** Captures the rows of new ids and forgets what is known of dropped ones. */
  const retain = (): void => {
    const selection = get();
    for (const known of [rows, touched, seen]) {
      for (const id of known.keys()) if (!has(id, selection)) known.delete(id);
    }
    for (const ids of [selection.include, selection.exclude]) {
      for (const id of ids.keys()) {
        const row = rowOf(id);
        if (row !== undefined) rows.set(id, row);
        if (!seen.has(id) && isFresh(id)) seen.add(id);
      }
    }
  };
  const touch = (id: string, row: TRow | undefined): void => {
    touched.set(id, (changes += 1));
    if (row !== undefined) rows.set(id, row);
  };
  /** Rows of a request outside the view that was sent at `since`. */
  const noteAux = (answer: readonly TRow[], since: number): void => {
    for (const row of answer) {
      const id = ctx.getRowId(row);
      if (has(id) && (touched.get(id) ?? 0) <= since) touch(id, row);
    }
  };

  /** The same rows are selected, described anew: no event, and the next publication shows it. */
  const amend = (next: Selection<TRow>): void => {
    const current = get();
    if (next === current) return;
    if (recount?.selection === current) recount = { ...recount, selection: next };
    store.mutate((s) => void (s.selection = next));
  };
  /** Records where these ids are now: a row may have moved to another group. */
  const place = (ids: readonly string[], pathFor = pathOf): void => {
    const { include, exclude } = get();
    const moved = new Map<string, PathKey>();
    for (const id of ids) {
      const path = pathFor(id);
      if (path !== null && path !== (include.get(id) ?? exclude.get(id))) moved.set(id, path);
    }
    if (moved.size === 0) return;
    amend(repathIds(get(), moved));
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

  /** Asks the server for the count, after a short delay, unless it is exact by then. */
  const askCount = (): void => {
    cancelTimer?.();
    cancelTimer = deps.tasks.after(RECOUNT_DELAY_MS, async () => {
      const selection = get();
      const adapter = ctx.adapter();
      const { signal } = requests;
      if (!adapter.countSelection || !needsMaterialisation(selection)) return;
      if (!ctx.isLive() || counting === signal || count().precision === "exact") return;
      const at = version;
      counting = signal;
      const answer = await fetch.aux("count-selection", "aux", signal, (s) =>
        adapter.countSelection!({ filter: toFilter(selection), signal: s }),
      );
      if (signal.aborted) return;
      counting = undefined;
      if (!answer.ok) return;
      if (at !== version || !selectionsEqual(selection, get())) {
        askCount();
        return;
      }
      recount = { selection: get(), value: answer.value };
      store.update((s) => ({ ...s }));
    });
  };
  /** Rows may have come, gone or changed groups: what was counted no longer holds. */
  const outdate = (): void => {
    changes += 1;
    version += 1;
    recount = undefined;
    rootStale = true;
  };
  const answered = (): void => {
    if (owed) askCount();
    owed = false;
  };

  // ─── Paths of ids that were never loaded ─────────────────────────────────────
  const cancelRequests = (): void => {
    requests.abort();
    requests = new AbortController();
  };
  const setResolving = (on: boolean): void => {
    if ((store.getSnapshot().selectionResolving === true) === on) return;
    store.update(({ selectionResolving: _was, ...s }) =>
      on ? { ...s, selectionResolving: true } : s,
    );
  };
  const resolvePaths = async (): Promise<void> => {
    const { groupBy, include, exclude } = get();
    const ids = [...include, ...exclude].flatMap(([id, path]) =>
      path === null && !rows.has(id) ? [id] : [],
    );
    const needed = groupBy.length > 0 && ids.length > 0;
    setResolving(needed);
    if (!needed || !ctx.isLive()) return; // start() asks again
    const adapter = ctx.adapter();
    const { signal } = requests;
    const since = changes;
    const pages: Promise<void>[] = [];
    for (let i = 0; i < ids.length; i += IDS_PER_REQUEST) {
      const page = ids.slice(i, i + IDS_PER_REQUEST);
      const range = (
        adapter.capabilities.pagination === "cursor"
          ? { kind: "cursor", direction: "next", limit: page.length }
          : { kind: "offset", offset: 0, limit: page.length }
      ) satisfies Range;
      pages.push(
        fetch
          .aux("resolve-paths", "aux", signal, (s, reason) =>
            adapter.getRows({ filter: { kind: "id-in", ids: page }, range }, { signal: s, reason }),
          )
          .then((answer) => {
            if (!signal.aborted && answer.ok && answer.value.kind === "flat") {
              noteAux(answer.value.rows, since);
            }
          }),
      );
    }
    await Promise.all(pages);
    if (signal.aborted || !ctx.isLive()) return;
    place(ids);
    setResolving(false);
  };

  // ─── Writing ─────────────────────────────────────────────────────────────────
  /** `anchorId`: undefined keeps the anchor, null removes it. `counted`: the exact new count. */
  const write = (
    next: Selection<TRow>,
    source: Source,
    anchorId?: string | null,
    counted?: number,
  ): void => {
    const { selection: previous, selectionAnchorId } = store.getSnapshot();
    const anchor = anchorId === undefined ? selectionAnchorId : (anchorId ?? undefined);
    const same = selectionsEqual(previous, next);
    if (same && anchor === selectionAnchorId) return;
    // Before the publication, so that its listeners read it.
    if (!same && counted !== undefined) recount = { selection: next, value: counted };
    store.update(({ selectionAnchorId: _was, ...s }) => ({
      ...s,
      selection: same ? previous : next,
      ...(anchor !== undefined && { selectionAnchorId: anchor }),
    }));
    if (same) return;
    retain();
    events.selectionChange.emit({ selection: next, previousSelection: previous, source });
  };

  const setRows = (ids: readonly string[], on: boolean, o: SelectRowsOptions = {}): void => {
    if (deps.isDestroyed() || (ids.length === 0 && !o.replace)) return;
    const previous = get();
    const refs = [...new Set(ids)].map((id) => ({ id, parent: pathOf(id) }));
    const next = setIds(o.replace ? none() : previous, refs, on);
    // The server's count stays exact while only rows change that the view shows to match.
    let counted: number | undefined;
    if (!o.replace && recount?.selection === previous && ids.every(isFresh)) {
      counted = recount.value;
      for (const { id, parent } of refs) {
        counted += Number(isSelected(next, id, parent)) - Number(isSelected(previous, id, parent));
      }
    }
    write(next, "api", o.anchorId ?? ids[ids.length - 1] ?? null, counted);
  };

  const invalid = (message: string): AdapterResult<never> => err(gridError("validation", message));

  /** Under the committed scope, with the paths the grid knows. */
  const rehome = (s: Selection<TRow>): Selection<TRow> => {
    const groupBy = groupByNow();
    const all = regrouped(s, groupBy);
    const paths = new Map<string, PathKey | null>();
    for (const [id, path] of [...s.include, ...s.exclude]) {
      if (path === null || all) paths.set(id, pathOf(id));
    }
    return repathIds({ ...s, scope: scopeNow(), groupBy }, paths);
  };

  const self: ScopedSelectionStore<TRow> = {
    get,
    set: (next, source) => write(next, source),
    save: () => serialize(get()),
    start() {
      cancelRequests();
      // No patch was heard while the grid did not run: what lands now tells.
      if (ctx.adapter().subscribe) self.countsStale();
      else askCount();
      void resolvePaths();
    },
    countsStale() {
      outdate();
      seen.clear();
      owed = true;
    },
    noteRows(landed) {
      const ids: string[] = [];
      const selection = get();
      for (const row of landed) {
        const id = ctx.getRowId(row);
        if (!has(id, selection)) continue;
        touch(id, row);
        seen.add(id);
        ids.push(id);
      }
      place(ids);
      answered();
    },
    noteGroups(scope, groups) {
      if (fetch.isOutdated()) return;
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
      answered();
    },
    notePatch(patch) {
      changes += 1;
      const selection = get();
      if (patch.kind === "group-update") {
        const { pathKey, rowCount } = patch;
        if (rowCount === undefined) return;
        const current = version;
        outdate();
        seen.clear();
        // Its own rule has a new count; those above and below it may have one that nobody told.
        const rules = new Map<PathKey, GroupRule>();
        for (const [key, rule] of selection.rules) {
          const own = key === pathKey;
          const near = isSameOrAncestorKey(key, pathKey) || isSameOrAncestorKey(pathKey, key);
          const holds = own || (!near && rule.dataVersion === current);
          rules.set(key, {
            ...rule,
            ...(own && { count: rowCount }),
            ...(holds && { dataVersion: version }),
          });
        }
        if (rules.size > 0) amend({ ...selection, rules });
        askCount();
        return;
      }
      const { rowId, kind } = patch;
      if (kind === "row-insert" || kind === "row-delete") {
        outdate();
        if (!query.isGrouped()) askCount();
      }
      if (kind === "row-delete") {
        const anchored = store.getSnapshot().selectionAnchorId === rowId;
        write(
          has(rowId) ? removeIds(selection, [rowId]) : selection,
          "patch",
          anchored ? null : undefined,
        );
      } else if (kind !== "row-move" && has(rowId)) {
        const before = rows.get(rowId);
        const row =
          kind !== "cell-update"
            ? patch.row
            : before && ({ ...before, [patch.field]: patch.value } as TRow);
        touch(rowId, row);
        if (row !== undefined) place([rowId], () => pathOfRow(row));
      }
    },
    rescope(facets) {
      const previous = get();
      const { selection, dropped } = onQueryChange(
        previous,
        facets,
        scopeNow(),
        groupByNow(),
        policy,
        (id) => {
          const row = rows.get(id);
          return row === undefined ? "pending" : pathOfRow(row);
        },
      );
      const scoped = facets.some((f) => f === "filter" || f === "search" || f === "params");
      const changed =
        dropped.some((part) => part !== "range") || (scoped && needsMaterialisation(previous));
      return { selection, changed, scoped, dropped };
    },
    onQueryCommitted({ facets }) {
      const previous = get();
      const rescoped = self.rescope(facets);
      // The reset that follows publishes: an unchanged membership needs no publication of its own.
      if (rescoped.changed) store.update((s) => ({ ...s, selection: rescoped.selection }));
      else store.mutate((s) => void (s.selection = rescoped.selection));
      self.adopted(previous, "view-change", rescoped);
    },
    adopted(previous, source, rescoped) {
      const selection = get();
      const { changed, scoped, dropped } = rescoped ?? {
        changed: !selectionsEqual(previous, selection),
        scoped: true,
        dropped: [],
      };
      if (scoped) outdate();
      if (!changed && recount?.selection === previous) recount = { ...recount, selection };
      cancelRequests();
      retain();
      if (changed) {
        events.selectionChange.emit({ selection, previousSelection: previous, source });
      }
      if (dropped.some((part) => part !== "range")) events.selectionNarrowed.emit({ dropped });
      askCount();
      void resolvePaths();
    },
    restore(raw) {
      let next = none();
      let described = false;
      if (!("kind" in raw)) {
        const parsed = deserialize(raw, next.scope);
        described = !parsed.ok || needsMaterialisation(parsed.value);
        if (parsed.ok) next = parsed.value;
        if (next.rules.size > 0) {
          // Counts of another session say nothing about this one.
          const rules = [...next.rules].map(([k, r]) => [k, { ...r, dataVersion: -1 }] as const);
          next = regrouped(next)
            ? fromIds(next.include.keys())
            : { ...next, rules: new Map(rules) };
        }
      } else if (raw.kind === "explicit") next = fromIds(raw.rowIds);
      else {
        described = true;
        if (filtersCanonicallyEqual(raw.scope.filter, next.scope.filter)) {
          next = { ...selectAll(next), exclude: fromIds(raw.excludedRowIds).include };
        }
      }
      if (next.base === "all" && !ctx.capabilities().selectAllAcrossPages) next = none();
      next = rehome(next);
      return { selection: next, cleared: described && !needsMaterialisation(next) };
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
      isRowSelected: (id) => isSelected(get(), id, pathOf(id)),
      getSelectedRows() {
        const ids = [...get().include.keys()];
        return {
          rows: ids.map(rowOf).filter((row) => row !== undefined),
          missingIds: ids.filter((id) => rowOf(id) === undefined),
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
        write(rehome(next), "api");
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
        if (!deps.isDestroyed()) write(none(), "api", null);
      },
    },
  };
  const destroyed = (): AdapterResult<void> =>
    err(gridError("lifecycle", "Grid has been destroyed."));

  registerSelectionHost(self.api, {
    adapter: ctx.adapter,
    guard: deps.guard,
    aux: fetch.aux,
    query: () => query.committed(),
    dataKey: () => `${changes}|${query.rowKey()}`,
    row: rowOf,
    groupNode(groupId) {
      const node = groupTree.nodeOf(groupId);
      if (!node) return undefined;
      const current = groupTree.isListed(node.pathKey) && !fetch.isOutdated();
      return { ...node, dataVersion: current ? version : -1 };
    },
    changes: () => changes,
    noteAux,
    prune(from, missing) {
      const current = get();
      const ids = missing.filter((id) => from.include.has(id) && current.include.has(id));
      if (ids.length === 0) return;
      write(removeIds(current, ids), "api");
      events.selectionPruned.emit({ ids });
    },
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
