/**
 * SelectionStore (master plan §7.1, §8.4): the grid's scoped selection (`sel.ts`), its policy on a
 * query change, the rows of its ids (INV-8), pruning, re-pathing and the honest count (INV-7).
 *
 * A toggle issues no request and publishes one snapshot. The store itself issues only two kinds of
 * request, both `aux`: `resolve-paths` for ids without a row after a groupBy change, and one
 * `count-selection` after a `follow` re-scope.
 */
import { err, gridError, ok, type AdapterResult } from "../adapter/errors";
import type { ExportRequest } from "../adapter/export-request";
import type { GroupClause, Range } from "../adapter/query";
import type { Precision } from "../adapter/selection-filter";
import type { QueryFacet } from "../diagnostics/fetch-reason";
import type { SelectionChangeEvent } from "../grid/events";
import type { GridSnapshot } from "../grid/grid-snapshot";
import { filtersCanonicallyEqual, selectionsEqual } from "../grid/internal/equality";
import type { GridContext, SelectionStore, TaskScope, ViewQuery } from "../grid/internal/seams";
import { encodePathKey, ROOT_PATH_KEY, type PathKey } from "../group-tree/path-key";
import type { Patch } from "../live/patch";
import {
  applyRange,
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
  toFilter,
  type QueryScope,
  type Selection,
  type SelectionDroppedPart,
  type SelectionGroupNode,
  type SelectionPolicy,
} from "./sel";
import type { GridStateSelection, RangeSelection } from "./selection";
import type { AuxRequest } from "./selection-host";

/** Delay before the exact re-count after a `follow` re-scope (§8.4.6). */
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

export interface SelectionStoreDeps<TRow> {
  readonly ctx: Pick<
    GridContext<TRow>,
    "adapter" | "capabilities" | "diagnostics" | "events" | "getRowId" | "isLive"
  >;
  readonly store: {
    getSnapshot(): GridSnapshot<TRow>;
    update(updater: (prev: GridSnapshot<TRow>) => GridSnapshot<TRow>): void;
    mutate(mutator: (snapshot: GridSnapshot<TRow>) => void): void;
  };
  readonly tasks: TaskScope;
  readonly policy: Partial<SelectionPolicy> | undefined;
  /** The committed view query. */
  query(): Pick<ViewQuery<TRow>, "filter" | "groupBy">;
  /** Commits a pending debounced query change (before a scope is captured or checked). */
  flushQuery(): void;
  /** A resident row. */
  row(rowId: string): TRow | undefined;
  /** The group path of a resident row; `null` when the row is not resident. */
  parentOf(rowId: string): PathKey | null;
  /** Rows of the whole match, as last reported. */
  total(): number | undefined;
  readonly aux: AuxRequest;
  isDestroyed(): boolean;
}

/** What a query change did to the selection. */
export interface SelectionRescope<TRow> {
  readonly selection: Selection<TRow>;
  /** The selected rows changed (not only their scope or paths). */
  readonly changed: boolean;
  readonly dropped: readonly SelectionDroppedPart[];
}

export interface ScopedSelectionStore<TRow> extends SelectionStore<TRow> {
  /** Starts requests that waited for the grid to run. */
  start(): void;
  /** `refresh` / `invalidate`: counts are not exact until something was read again. */
  countsStale(): void;
  /** Rows a request returned. */
  noteRows(rows: readonly TRow[]): void;
  notePatch(patch: Patch<TRow>): void;
  /** Group nodes a request returned: re-reads the rule counts (E-68). */
  noteGroups(nodes: Iterable<SelectionGroupNode>): void;
  row(rowId: string): TRow | undefined;
  prune(from: Selection<TRow>, missing: readonly string[]): void;
  /** Pure: the selection after the committed query changed in `facets`. */
  rescope(facets: readonly QueryFacet[]): SelectionRescope<TRow>;
  /** Pure: a saved selection under the committed query; `cleared` when it could not be kept. */
  restore(raw: GridStateSelection<TRow>): { selection: Selection<TRow>; cleared: boolean };
  /** After the caller published a selection (applyState): events, rows and follow-up requests. */
  adopted(previous: Selection<TRow>, source: Source, rescope?: SelectionRescope<TRow>): void;
  /** The selection part of an export request. */
  exportPayload(): AdapterResult<Pick<ExportRequest<TRow>, "selection" | "selectionFilter">>;
}

const fieldsOf = <TRow>(groupBy: readonly GroupClause<TRow>[] | undefined): readonly string[] =>
  (groupBy ?? []).map((clause) => String(clause.field));

const sameRanges = (a: readonly RangeSelection[], b: readonly RangeSelection[]): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

export const createSelectionStore = <TRow>(
  deps: SelectionStoreDeps<TRow>,
): ScopedSelectionStore<TRow> => {
  const { ctx, store, tasks } = deps;
  const { events } = ctx;
  let policy: SelectionPolicy = { ...library, ...deps.policy };
  /** Rows of the include and exclude ids (`selectedRows`, `exceptionRows`); never evicted. */
  const rows = new Map<string, TRow>();
  /** A refresh is due: the known total predates it. */
  let awaiting = false;
  /** The server's count of exactly this selection. */
  let recount: { readonly selection: Selection<TRow>; readonly value: number } | undefined;
  /** Bumped when the data may have changed under a running count. */
  let dataVersion = 0;
  let requests = new AbortController();
  let cancelRecount: (() => void) | undefined;

  const get = (): Selection<TRow> => store.getSnapshot().selection;
  const scopeNow = (): QueryScope<TRow> => {
    const { filter } = deps.query();
    return filter === undefined ? {} : { filter };
  };
  const groupByNow = (): readonly string[] => fieldsOf(deps.query().groupBy);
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
  const pathOf = (rowId: string): PathKey | null => {
    const resident = deps.parentOf(rowId);
    if (resident !== null) return resident;
    const row = rows.get(rowId);
    return row === undefined ? null : pathOfRow(row);
  };
  /** Captures the rows of new ids and forgets the rows of dropped ones. */
  const retain = (): void => {
    const { include, exclude } = get();
    for (const id of rows.keys()) if (!include.has(id) && !exclude.has(id)) rows.delete(id);
    for (const ids of [include, exclude]) {
      for (const id of ids.keys()) {
        const row = rows.has(id) ? undefined : deps.row(id);
        if (row !== undefined) rows.set(id, row);
      }
    }
  };

  // ─── Requests ────────────────────────────────────────────────────────────────
  const dataChanged = (): void => {
    dataVersion += 1;
    if (!recount) return;
    recount = undefined;
    scheduleRecount();
  };
  const cancelRequests = (): void => {
    requests.abort();
    requests = new AbortController();
    cancelRecount?.();
    cancelRecount = undefined;
    recount = undefined;
    if (store.getSnapshot().selectionResolving) {
      store.mutate((s) => void delete s.selectionResolving);
    }
  };
  const scheduleRecount = (): void => {
    cancelRecount?.();
    cancelRecount = tasks.after(RECOUNT_DELAY_MS, () => {
      cancelRecount = undefined;
      const selection = get();
      const adapter = ctx.adapter();
      if (!ctx.isLive() || !adapter.countSelection || count().precision === "exact") return;
      const version = dataVersion;
      void deps
        .aux("count-selection", "aux", requests.signal, (signal) =>
          adapter.countSelection!({ filter: toFilter(selection), signal }),
        )
        .then((result) => {
          if (!result.ok || get() !== selection || deps.isDestroyed()) return;
          if (version !== dataVersion) return scheduleRecount();
          recount = { selection, value: result.value };
          store.update((s) => ({ ...s }));
        });
    });
  };
  /** Re-paths the ids that have no row (§8.4.4b). Group checkboxes are disabled meanwhile. */
  const resolvePaths = (): void => {
    if (groupByNow().length === 0) return;
    const { include, exclude } = get();
    const ids = [...include, ...exclude].flatMap(([id, path]) =>
      path === null && !rows.has(id) ? [id] : [],
    );
    if (ids.length === 0) return;
    store.mutate((s) => {
      s.selectionResolving = true;
    });
    if (!ctx.isLive()) return; // start() asks again
    const { signal } = requests;
    const pages: Promise<void>[] = [];
    for (let i = 0; i < ids.length; i += IDS_PER_REQUEST) {
      const page = ids.slice(i, i + IDS_PER_REQUEST);
      const range: Range =
        ctx.capabilities().pagination === "cursor"
          ? { kind: "cursor", direction: "next", limit: page.length }
          : { kind: "offset", offset: 0, limit: page.length };
      pages.push(
        deps
          .aux("resolve-paths", "aux", signal, (s, reason) =>
            ctx.adapter().getRows({ filter: { kind: "id-in", ids: page }, range }, { signal: s, reason }),
          )
          .then((result) => {
            if (signal.aborted || !result.ok || result.value.kind !== "flat") return;
            for (const row of result.value.rows) rows.set(ctx.getRowId(row), row);
          }),
      );
    }
    void Promise.all(pages).then(() => {
      if (signal.aborted || deps.isDestroyed()) return;
      const paths = new Map<string, PathKey | null>();
      for (const id of ids) {
        const row = rows.get(id);
        if (row !== undefined) paths.set(id, pathOfRow(row));
      }
      store.update(({ selectionResolving: _done, ...s }) => ({
        ...s,
        selection: repathIds(s.selection, paths),
      }));
      retain();
    });
  };

  // ─── Count (INV-7) ───────────────────────────────────────────────────────────
  const count = (): SelectionCount => {
    const selection = get();
    if (recount?.selection === selection) return { value: recount.value, precision: "exact" };
    const precise = ctx.capabilities().totalCount;
    const total = precise === "none" ? null : (deps.total() ?? null);
    const result = countOf(selection, total, ctx.diagnostics.epoch());
    const unsure = needsMaterialisation(selection) && (awaiting || precise !== "exact");
    return unsure && result.precision === "exact" ? { ...result, precision: "approximate" } : result;
  };

  // ─── Writing ─────────────────────────────────────────────────────────────────
  /** `anchorId`: undefined keeps the anchor, null removes it. */
  const write = (next: Selection<TRow>, source: Source, anchorId?: string | null): void => {
    const snapshot = store.getSnapshot();
    const previous = snapshot.selection;
    const same = selectionsEqual(previous, next);
    if (same && (anchorId === undefined || (anchorId ?? undefined) === snapshot.selectionAnchorId)) {
      return;
    }
    store.update((s) => {
      const updated = { ...s, selection: same ? previous : next };
      if (anchorId === null) delete updated.selectionAnchorId;
      else if (anchorId !== undefined) updated.selectionAnchorId = anchorId;
      return updated;
    });
    if (same) return;
    if (!needsMaterialisation(next)) cancelRecount?.();
    retain();
    events.selectionChange.emit({ selection: next, previousSelection: previous, source });
  };

  const setRows = (ids: readonly string[], on: boolean, o: SelectRowsOptions = {}): void => {
    if (deps.isDestroyed() || (ids.length === 0 && !o.replace)) return;
    const previous = get();
    const next = applyRange(
      o.replace ? none() : previous,
      {
        anchorId: "",
        anchorQueryKey: "",
        ids: ids.map((id) => ({ id, parent: pathOf(id) })),
        targetState: on,
      },
      "toggle-to-target",
    );
    // An exact server count stays exact when only loaded rows (in the scope) change.
    let delta = 0;
    const counted =
      recount?.selection === previous && ids.every((id) => deps.row(id) !== undefined);
    if (counted) {
      for (const id of new Set(ids)) {
        const parent = pathOf(id);
        delta += Number(isSelected(next, id, parent)) - Number(isSelected(previous, id, parent));
      }
    }
    const known = recount?.value;
    write(next, "api", o.anchorId ?? ids[ids.length - 1] ?? null);
    if (counted && get() === next) recount = { selection: next, value: known! + delta };
  };

  const destroyedErr = (): AdapterResult<void> | undefined =>
    deps.isDestroyed() ? err(gridError("lifecycle", "Grid has been destroyed.")) : undefined;
  const invalid = (message: string): AdapterResult<never> => err(gridError("validation", message));

  /** Under the committed scope, with the paths the grid knows. */
  const rehome = (s: Selection<TRow>): Selection<TRow> => {
    const groupBy = groupByNow();
    const regrouped = groupBy.join("\0") !== s.groupBy.join("\0");
    const paths = new Map<string, PathKey | null>();
    for (const ids of [s.include, s.exclude]) {
      for (const [id, path] of ids) if (path === null || regrouped) paths.set(id, pathOf(id));
    }
    const homed = { ...s, scope: scopeNow(), groupBy };
    return paths.size === 0 ? homed : repathIds(homed, paths);
  };

  const self: ScopedSelectionStore<TRow> = {
    get,
    set: (next, source) => write(next, source),
    row: (id) => deps.row(id) ?? rows.get(id),
    start: resolvePaths,
    countsStale() {
      awaiting = true;
      dataChanged();
    },
    noteRows(landed) {
      awaiting = false;
      const { include, exclude } = get();
      if (include.size + exclude.size === 0) return;
      for (const row of landed) {
        const id = ctx.getRowId(row);
        if (include.has(id) || exclude.has(id)) rows.set(id, row);
      }
    },
    notePatch(patch) {
      const { rowId } = patch;
      if (patch.kind === "cell-update") {
        const row = rows.get(rowId);
        if (row !== undefined) rows.set(rowId, { ...row, [patch.field]: patch.value } as TRow);
        return;
      }
      if (patch.kind === "row-delete") {
        const current = get();
        if (current.include.has(rowId) || current.exclude.has(rowId)) {
          write(removeIds(current, [rowId]), "patch");
        }
        if (store.getSnapshot().selectionAnchorId === rowId) write(get(), "patch", null);
      } else if (patch.kind !== "row-move" && rows.has(rowId)) rows.set(rowId, patch.row);
      if (patch.kind !== "row-update") dataChanged();
    },
    noteGroups(nodes) {
      awaiting = false;
      const current = get();
      if (current.rules.size === 0) return;
      const next = refreshCounts(current, nodes);
      // Same membership: the publication of the landing shows the counts.
      if (next !== current) store.mutate((s) => void (s.selection = next));
    },
    prune(from, missing) {
      const current = get();
      const ids = missing.filter((id) => from.include.has(id) && current.include.has(id));
      if (ids.length === 0) return;
      write(removeIds(current, ids), "api");
      events.selectionPruned.emit({ ids });
    },
    rescope(facets) {
      const previous = get();
      const groupBy = groupByNow();
      const { selection, dropped } = onQueryChange(
        previous,
        facets,
        scopeNow(),
        groupBy,
        policy,
        (id) => {
          const row = rows.get(id);
          return row === undefined ? "pending" : pathOfRow(row);
        },
      );
      const scoped = facets.some((f) => f === "filter" || f === "search" || f === "params");
      const changed =
        dropped.some((part) => part !== "range") || (scoped && needsMaterialisation(previous));
      return { selection, changed, dropped };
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
      const { selectionResolving } = store.getSnapshot();
      cancelRequests();
      retain();
      if (rescoped ? rescoped.changed : !selectionsEqual(previous, selection)) {
        events.selectionChange.emit({ selection, previousSelection: previous, source });
      }
      const dropped = rescoped?.dropped ?? [];
      if (dropped.some((part) => part !== "range")) events.selectionNarrowed.emit({ dropped });
      if (rescoped?.changed && needsMaterialisation(selection)) scheduleRecount();
      if (
        rescoped === undefined ||
        selectionResolving ||
        previous.groupBy.join("\0") !== selection.groupBy.join("\0")
      ) {
        resolvePaths();
      }
    },
    restore(raw) {
      let next = none();
      let described = false;
      if (!("kind" in raw)) {
        const parsed = deserialize(raw, scopeNow());
        described = !parsed.ok || needsMaterialisation(parsed.value);
        if (parsed.ok) next = parsed.value;
        const regrouped = next.groupBy.join("\0") !== groupByNow().join("\0");
        if (next.rules.size > 0) {
          // Counts of another session say nothing about this one.
          const rules = [...next.rules].map(([k, r]) => [k, { ...r, dataVersion: -1 }] as const);
          next = regrouped
            ? fromIds(next.include.keys(), scopeNow(), groupByNow())
            : { ...next, rules: new Map(rules) };
        }
      } else if (raw.kind === "explicit") next = fromIds(raw.rowIds, next.scope, next.groupBy);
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
      const { base, rules, include, exclude } = get();
      if (base === "none" && rules.size === 0) {
        return ok({ selection: { kind: "explicit", rowIds: [...include.keys()] } });
      }
      if (base === "all" && rules.size === 0 && include.size === 0) {
        return ok({ selection: { kind: "all-matching", excludedRowIds: [...exclude.keys()] } });
      }
      if (!ctx.capabilities().exportSelectionFilter) {
        return invalid("Adapter cannot export a selection that contains whole groups.");
      }
      return ok({ selectionFilter: toFilter(get()) });
    },
    api: {
      getSelection: get,
      getSelectionCount: count,
      isRowSelected: (id) => isSelected(get(), id, pathOf(id)),
      getSelectedRows() {
        const found: TRow[] = [];
        const missingIds: string[] = [];
        for (const id of get().include.keys()) {
          const row = self.row(id);
          if (row === undefined) missingIds.push(id);
          else found.push(row);
        }
        return { rows: found, missingIds };
      },
      setSelection(next) {
        const guard = destroyedErr();
        if (guard) return guard;
        if (needsMaterialisation(next)) {
          // The scope must match the query the caller sees: a pending debounced filter commits.
          deps.flushQuery();
          if (next.base === "all" && !ctx.capabilities().selectAllAcrossPages) {
            return invalid("Adapter does not support selecting all rows across pages.");
          }
          if (!filtersCanonicallyEqual(next.scope.filter, scopeNow().filter)) {
            return invalid("The selection's scope filter must equal the active filter.");
          }
          if (next.rules.size > 0 && next.groupBy.join("\0") !== groupByNow().join("\0")) {
            return invalid("The selection's group rules must use the active groupBy.");
          }
        }
        write(rehome(next), "api");
        return ok(undefined);
      },
      selectAllMatching() {
        const guard = destroyedErr();
        if (guard) return guard;
        deps.flushQuery();
        return self.api.setSelection(selectAll(none()));
      },
      setSelectionPolicy(next) {
        const guard = destroyedErr();
        if (guard) return guard;
        policy = { ...policy, ...next };
        return ok(undefined);
      },
      getSelectionPolicy: () => policy,
      selectRows: (ids, o) => setRows(ids, true, o),
      deselectRows: (ids) => setRows(ids, false),
      clearSelection() {
        if (!deps.isDestroyed()) write(none(), "api", null);
      },
      setCellRanges(cellRanges) {
        const previous = store.getSnapshot().cellRanges ?? [];
        if (deps.isDestroyed() || sameRanges(previous, cellRanges)) return;
        store.update((s) => ({ ...s, cellRanges }));
        events.cellRangesChange.emit({ cellRanges });
      },
    },
  };
  return self;
};
