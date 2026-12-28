/**
 * SelectionStore (master plan §7.1, §8.4): the grid's scoped selection (`sel.ts`), its policy on a
 * query change, the rows of its ids (INV-8), pruning, re-pathing and the honest count (INV-7).
 *
 * It is a model that `createGrid` receives (`selection: scopedSelection()`), so a grid that selects
 * nothing does not bundle it. A toggle issues no request and publishes one snapshot. Three requests
 * are its own: `count-selection`, when the count is not exact after the data or the query changed
 * (§8.4.6), `resolve-paths`, for ids whose group nothing in the view tells (§8.4.4b), and `matches`,
 * when a wider gesture dropped ticked rows that the filter may hide, or when rows on screen may not match
 * the query of a select-all (a patch, a pinned row).
 *
 * One rule for every answer (DV-05-23): it speaks for the moment it was asked at. The grid keeps a
 * clock of what it hears, and for each id when it last heard of its row and of its group. An answer
 * is taken for an id only when nothing was heard about it since; what it leaves open is asked again.
 */
import {
  destroyedErr,
  err,
  gridError,
  invalid,
  ok,
  type AdapterResult,
  type GridError,
} from "../adapter/errors";
import type { ExportRequest } from "../adapter/export-request";
import { sourceOf } from "../adapter/source-of";
import type { FilterExpr, GroupClause } from "../adapter/query";
import type { Precision } from "../adapter/selection-filter";
import type { QueryFacet } from "../diagnostics/fetch-reason";
import { pageRange } from "../fetch/cursor-walk";
import type { GridFetchScheduler } from "../fetch/fetch-scheduler";
import type { SelectionChangeEvent, SelectionNarrowedEvent } from "../grid/events";
import type { GridSnapshot } from "../grid/grid-snapshot";
import { pathMisfit } from "../grid/group-scope";
import { deepValueEquals } from "../grid/state-codec";
import { selectionsEqual } from "../grid/internal/equality";
import type {
  QueryCommit,
  GridContext,
  QueryController,
  SelectionStore,
  TaskScope,
} from "../grid/internal/seams";
import type { GroupTreeController } from "../group-tree/group-tree-controller";
import {
  ancestorOrSelfKeys,
  isAncestorKey,
  ROOT_PATH_KEY,
  type GroupPath,
  type PathKey,
} from "../group-tree/path-key";
import { pathOfRowIn } from "./path-of-row";
import type { LivePatch } from "../live/patch";
import type { LegacyProjection } from "../projection/projection";
import { programmaticFilterFieldIds } from "../query/state-refs";
import { rowShape } from "../query/view-facets";
import type { RangeEndpoint } from "./range-resolver";
import {
  applyRange,
  count as countOf,
  empty,
  fromIds,
  isReserved,
  isSelected,
  library,
  needsMaterialisation,
  onQueryChange,
  parse,
  refreshCounts,
  removeIds,
  repathIds,
  sameScope,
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
import {
  NO_ROW_SELECTED,
  rangePending,
  registerSelectionHost,
  rowsChanged,
  type RangeRun,
} from "./selection-host";

/** Delay before the requests of the selection (§8.4.6). */
const ASK_DELAY_MS = 150;
/** Ids per `aux:resolve-paths` request (the server `maxIdIn`). */
const IDS_PER_REQUEST = 500;
/** A failed `resolve-paths` is asked again after 1 s, then after twice as long each time, up to this. */
const MAX_RETRY_MS = 30_000;

/** A range that has no answer by then is given up: bulk actions wait for it. */
const RANGE_TIMEOUT_MS = 30_000;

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

/** What the grid knows of an include or exclude id. The numbers are times of its clock; -1 = never. */
interface Known<TRow> {
  /** Its row, refreshed by answers and patches, never evicted (`selectedRows`, `exceptionRows`). */
  row: TRow | undefined;
  /** The last news of any part of the row. */
  rowAt: number;
  /** When `row` was complete; patches of single cells do not make an old copy new. */
  wholeAt: number;
  /** The last news of the group it is in. */
  pathAt: number;
  /** When the view last showed it. */
  seenAt: number;
  /** When a look-up last said that it does not exist. */
  goneAt: number;
}

/** The modules of the grid that the selection reads. */
export interface SelectionStoreDeps<TRow> {
  readonly ctx: GridContext<TRow>;
  readonly store: {
    getSnapshot(): GridSnapshot<TRow>;
    update(updater: (prev: GridSnapshot<TRow>) => GridSnapshot<TRow>): void;
    mutate(mutator: (snapshot: GridSnapshot<TRow>) => void): void;
  };
  readonly query: Pick<
    QueryController<TRow>,
    "committed" | "flush" | "isGrouped" | "rowKey" | "toQuery"
  >;
  readonly fetch: Pick<
    GridFetchScheduler<TRow>,
    "aux" | "cache" | "groupedTotal" | "isOutdated" | "matches"
  >;
  readonly groupTree: Pick<
    GroupTreeController<TRow>,
    "child" | "group" | "isListed" | "renderRow" | "tree"
  >;
  readonly projection: Pick<LegacyProjection<TRow>, "row" | "renderRow">;
  /** Rows that show above the list, whether they match its query or not (`keepOnTop()`). */
  readonly topIds?: (() => readonly string[]) | undefined;
  readonly tasks: TaskScope;
  /** `lifecycle` error unless the grid is running. */
  guard(operation: string): AdapterResult<void> | undefined;
  /**
   * Why a selection may only be a list of ids now: the rows on screen depend on a search of the
   * adapter's own or on params, which a scope does not carry yet. A select-all or a ticked group would
   * then stand for rows that nobody sees.
   */
  scopeError(): GridError | undefined;
  isDestroyed(): boolean;
}

export interface ScopedSelectionStore<TRow> extends SelectionStore<TRow> {
  /** The grid runs (again): reads what it could not read, or may have missed, while it did not. */
  start(): void;
  /** The grid stops, or changes its adapter: what is on its way is not heard. */
  halt(): void;
  /** The JSON form for `getState()`. */
  save(): SerializedSelection;
  /**
   * `refresh` / `invalidate`: counts are not exact until something was read again, and neither are the
   * rows kept for the selection, unless a patch said what changed (`heard`).
   */
  countsStale(heard?: boolean): void;
  /** Rows of the view that a request returned; `scope`: the group they are in. */
  noteRows(rows: readonly TRow[], scope?: PathKey): void;
  notePatch(patch: LivePatch<TRow>): void;
  /**
   * What the adapter says, when it says it: the ranges being read depend on it. What `waits` changes
   * nothing else yet: the selection is about the list on screen.
   */
  announced(patch?: LivePatch<TRow>, waits?: boolean): void;
  /** A row left the list, by a patch that waited. */
  pruneDeleted(rowId: string): void;
  /** The groups of `scope` that a request returned: re-reads the rule counts (E-68). */
  noteGroups(scope: PathKey, groups: readonly PathKey[]): void;
  /** Reads the selection of a saved state; a `validation` error when it is not understood. */
  read(raw: unknown): AdapterResult<Selection<TRow>>;
  /**
   * The selection of the initial state, under its query. One that is not understood is dropped, and
   * `events.selectionNarrowed` says so at the start.
   */
  init(raw: unknown, widened: boolean): void;
  /**
   * The query changed: the policy decides what stays selected; with `saved`, that selection
   * takes its place, or only its ticked ids when it describes rows of another query. `widened`: the
   * state lost a filter, so its query matches more than it did. Nothing is published: call the result
   * once the new query is.
   */
  change(
    commit: Pick<QueryCommit, "facets" | "filterChanged">,
    saved?: Selection<TRow>,
    widened?: boolean,
  ): () => void;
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
  /** Counts refreshes, answers and patches: the clock of {@link Known}. */
  let clock = 0;
  /** What is known of the include and exclude ids. */
  const known = new Map<string, Known<TRow>>();
  /** Any row that landed: it tells which fields the id of a row is made of. */
  let sample: TRow | undefined;
  /** New values of marked rows that came before one: it judges them. */
  const unread = new Map<string, Extract<LivePatch<TRow>, { kind: "cell-update" }>>();
  /** Since then the rows may have changed without a word: older copies are not certain. */
  let silentAt = 0;
  /** Since then the rows may be elsewhere: ids that the view did not show again are not certain. */
  let staleAt = 0;
  /** The last patch, refresh or invalidate: an answer asked for before it may not count it. */
  let changedAt = 0;
  let heldAt = 0;
  /** The last time that rows or groups landed. */
  let landedAt = 0;
  /**
   * Rows that the grid shows and the view does not vouch for: a patch may have moved them out of the
   * query, or they are pinned, or on top. What the server said of each: does it match the query?
   */
  const told = new Map<string, boolean | undefined>();
  /** Those of them to ask about. */
  const doubts = new Set<string>();
  /** Ids of a grouped view whose group is unknown, or may be another one by now. */
  const lost = new Set<string>();
  /** The generation of the data: rule counts and running counts of an earlier one are out of date. */
  let version = 0;
  /** The leaf count of a grouped view is older than this generation. */
  let rootStale = false;
  /** The server's count of exactly this selection. */
  let recount: { readonly selection: Selection<TRow>; readonly value: number } | undefined;
  let requests: AbortController | undefined;
  /** The requests of this signal are on their way. */
  let asking: AbortSignal | undefined;
  /** Asked for while it was asking. */
  let again = false;
  /** What an initial state could not keep: said when the grid starts and somebody can listen. */
  let owed: SelectionNarrowedEvent | undefined;
  let retryMs = 0;
  let cancelTimer: (() => void) | undefined;
  /** The query of the time when the Shift anchor was set, and where its row was, if it was loaded. */
  let anchored: { readonly queryKey: string; readonly slot: ReturnType<typeof slotOf> } | undefined;
  /** The ranges being read, and the one of the last gesture. */
  const runs = new Set<RangeRun<TRow>>();
  let gesture: RangeRun<TRow> | undefined;

  const get = (): Selection<TRow> => store.getSnapshot().selection;
  const has = (id: string, { include, exclude } = get()): boolean =>
    include.has(id) || exclude.has(id);
  const recorded = (id: string, { include, exclude } = get()): PathKey | null =>
    include.get(id) ?? exclude.get(id) ?? null;
  /**
   * The rows that a select-all stands for. A search of the adapter's own and params have a reserved
   * place in it: until they are sent, `deps.scopeError` refuses.
   */
  const scopeNow = (): QueryScope<TRow> => {
    const { filter, groupBy = [], computedColumns = [] } = query.committed();
    // The server needs the expression of a computed column that the filter or a group names.
    const named = new Set([
      ...programmaticFilterFieldIds(filter),
      ...groupBy.map((clause) => String(clause.field)),
    ]);
    const used = computedColumns.filter(({ id }) => named.has(id));
    return { ...(filter && { filter }), ...(used.length > 0 && { computedColumns: used }) };
  };
  const groupByNow = (): readonly string[] =>
    (query.committed().groupBy ?? []).map((clause: GroupClause<TRow>) => String(clause.field));
  const regrouped = (s: Selection<TRow>): boolean =>
    JSON.stringify(s.groupBy) !== JSON.stringify(groupByNow());
  const none = (): Selection<TRow> => empty(scopeNow(), groupByNow());

  // ─── Paths and rows ──────────────────────────────────────────────────────────
  const pathOfRow = (row: TRow): PathKey =>
    pathOfRowIn(ctx.adapter(), row, query.committed().groupBy ?? []);
  /** The group of a row; `null` when nothing tells. */
  const pathOf = (id: string): PathKey | null => {
    const own = known.get(id);
    // What was heard last. A collapsed group may still list a row that has left it.
    const path = own && !regrouped(get()) ? recorded(id) : null;
    if (path !== null) return path;
    const listed = query.isGrouped() ? groupTree.tree().slotOfRow(id)?.scope : undefined;
    if (listed !== undefined) return listed;
    const row = own?.row ?? projection.row(id);
    return row === undefined ? null : pathOfRow(row);
  };
  /**
   * Lines under a row are not rows of the query: never selected (D-25). One that was just collapsed is
   * on screen until the next frame.
   */
  const isRow = (id: string): boolean => {
    const shown =
      projection.renderRow(id) ?? store.getSnapshot().rows.find((row) => row.rowId === id);
    if (shown) return shown.kind !== "child";
    // Not on display: the id tells (`getChildRowId`).
    return !ctx.adapter().getChildren || !/^child:[^/]*\//.test(id);
  };
  /** The view holds this row, in a block that is up to date. */
  const isFresh = (id: string): boolean =>
    !fetch.isOutdated() &&
    (query.isGrouped() ? groupTree.tree().cache : fetch.cache)
      .locate(id)
      .some(({ block }) => block.state === "ready" && block.key.queryKey === query.rowKey());
  /**
   * This value gives its row, which nobody has seen, another id: in `seen` the id changes with the field,
   * and it is not the id that the row has. `getRowId` is code of the app, and may throw for a copy. When it
   * reads one without a change as well, a throw is about this field: nobody knows which id it is then.
   * Else nothing is known, and the mark stays.
   */
  const isNewId = (
    { rowId, field, value, previousValue }: Extract<LivePatch<TRow>, { kind: "cell-update" }>,
    seen: TRow,
  ): boolean => {
    const idWith = (change: object): string =>
      ctx.getRowId(
        // With its methods and getters.
        Object.create(Object.getPrototypeOf(seen), {
          ...Object.getOwnPropertyDescriptors(seen),
          ...Object.getOwnPropertyDescriptors(change),
        }),
      );
    let isReadable = false;
    try {
      isReadable = idWith({}) === ctx.getRowId(seen);
      const id = idWith({ [field]: value });
      return isReadable && id !== rowId && id !== idWith({ [field]: previousValue });
    } catch {
      return isReadable && !deepValueEquals(value, previousValue);
    }
  };
  /** A marked row has another id: a mark that stayed would be on the next row with this one. */
  const dropRenamed = (rowId: string): void => {
    const isUnseen = has(rowId) && slotOf(rowId) === undefined;
    self.pruneDeleted(rowId);
    // No row on screen shows that the mark is gone. One that was left out of a select-all is in it now.
    if (isUnseen) {
      events.selectionNarrowed.emit({ dropped: ["ids"], ids: [rowId], reason: "new-id" });
    }
  };
  /** A patch may have taken it out of the query, or the server says so. */
  const isDoubted = (id: string): boolean => told.has(id) && !told.get(id);
  /** It is known to match the query of a select-all. */
  const isVouched = (id: string): boolean =>
    told.has(id) ? told.get(id) === true : scopeNow().filter === undefined || isFresh(id);
  const setFlag = (flag: "selectionResolving" | "rangeResolving", on: boolean): void => {
    const value = on || undefined;
    if (store.getSnapshot()[flag] !== value) store.update((s) => ({ ...s, [flag]: value }));
  };
  const setResolving = (on: boolean): void => setFlag("selectionResolving", on);
  /** Captures the rows of new ids and forgets what is known of dropped ones. */
  const retain = (selection = get()): void => {
    const grouped = query.isGrouped();
    for (const ids of [known, lost]) {
      for (const id of ids.keys()) if (!has(id, selection)) ids.delete(id);
    }
    for (const ids of [selection.include, selection.exclude]) {
      for (const [id, path] of ids) {
        const own = known.get(id);
        if (own && own.seenAt >= staleAt) continue;
        const fresh = isFresh(id);
        if (own) {
          if (fresh && !isDoubted(id)) own.seenAt = clock;
          continue;
        }
        const at = fresh ? clock : -1;
        // Live patches change the loaded rows of flat views only: those of a grouped one may be old.
        const row = grouped ? (fresh ? projection.row(id) : undefined) : fetch.cache.row(id);
        known.set(id, { row, rowAt: at, wholeAt: at, pathAt: at, seenAt: at, goneAt: -1 });
        if (grouped && (path === null || !fresh)) lost.add(id);
      }
    }
    // It publishes: not before the selection that this is about.
    if (lost.size === 0 && selection === get()) setResolving(false);
  };

  /**
   * The same rows are selected, described anew: no event. It is published, because the groups of the
   * rows can show it; `isQuiet` when a publication follows anyway.
   */
  const amend = (next: Selection<TRow>, isQuiet = false): void => {
    const current = get();
    if (next === current) return;
    if (recount?.selection === current) recount = { ...recount, selection: next };
    if (isQuiet) store.mutate((s) => void (s.selection = next));
    else store.update((s) => ({ ...s, selection: next }));
  };
  /** Records where ids are now: a row may have moved to another group. */
  const place = (found: readonly (readonly [string, PathKey | null])[]): void => {
    const selection = get();
    const moved = found.filter(([id, path]) => {
      if (path !== null) lost.delete(id);
      return path !== recorded(id, selection);
    });
    if (moved.length > 0) amend(repathIds(selection, new Map(moved)));
  };
  /** Rows of a request outside the view, sent at `since` (the rule above). */
  const noteAnswer = (answer: readonly TRow[], since: number): void => {
    const found: (readonly [string, PathKey])[] = [];
    for (const row of answer) {
      const id = ctx.getRowId(row);
      const own = known.get(id);
      if (own === undefined) continue;
      if (own.rowAt <= since) Object.assign(own, { row, rowAt: since, wholeAt: since });
      if (own.pathAt <= since) {
        own.pathAt = since;
        found.push([id, pathOfRow(row)]);
      } else if (recorded(id) !== null) lost.delete(id);
    }
    place(found);
    // Unheard changes since: the best there is, and still to be confirmed.
    if (since < silentAt && query.isGrouped()) for (const [id] of found) lost.add(id);
  };

  // ─── Shift-range (`range-resolver.ts`) ───────────────────────────────────────
  const slotOf = (id: string): Pick<RangeEndpoint, "scope" | "offset"> | undefined => {
    if (query.isGrouped()) return groupTree.tree().slotOfRow(id);
    const at = fetch.cache.locate(id).at(-1);
    return at?.block.key.queryKey === query.rowKey()
      ? { scope: ROOT_PATH_KEY, offset: at.block.start + at.index }
      : undefined;
  };
  const setAnchor = (id: string): void => {
    anchored = { queryKey: query.rowKey(), slot: slotOf(id) };
  };
  const endpoint = (rowId: string): RangeEndpoint | undefined => {
    const slot = slotOf(rowId);
    return slot && { rowId, queryKey: query.rowKey(), ...slot };
  };
  const startRange = (forGesture: boolean, signal?: AbortSignal): RangeRun<TRow> => {
    const abort = new AbortController();
    let stopTimer: (() => void) | undefined;
    const run: RangeRun<TRow> = {
      signal: abort.signal,
      error: undefined,
      heard: new Map(),
      moved: false,
      gone: new Map(),
      rows: [],
      wait() {
        const late = (): void => run.end(gridError("network", "The adapter request timed out."));
        stopTimer = deps.tasks.after(RANGE_TIMEOUT_MS, late);
        if (forGesture) setFlag("rangeResolving", true);
      },
      end(error = gridError("aborted", "Request cancelled.")) {
        if (!runs.delete(run)) return;
        run.error = error;
        stopTimer?.();
        abort.abort();
        if (gesture !== run) return;
        gesture = undefined;
        setFlag("rangeResolving", false);
      },
      select(ids, on, from, next = from?.rowId) {
        run.end(); // done: the change below is its own
        const refs = ids
          .filter(({ id }) => isRow(id))
          .map(({ id, parent }) => ({
            id,
            parent: pathOf(id) ?? parent,
            // The other rows were read for the range, by the query.
            unsure: isDoubted(id),
          }));
        if (next !== from?.rowId) setAnchor(next!);
        const input = {
          anchorId: from?.rowId ?? next!,
          anchorQueryKey: query.rowKey(),
          ids: refs,
          targetState: on,
        };
        write(applyRange(get(), input, policy.rangeMode), "api", next);
        for (const [answer, since] of run.rows) {
          const unheard = answer.filter((row) => !run.heard.has(ctx.getRowId(row)));
          noteAnswer(unheard, since);
        }
        if (query.isGrouped() || needsMaterialisation(get())) placeAll();
      },
    };
    if (forGesture) {
      gesture?.end();
      gesture = run;
    }
    runs.add(run);
    if (signal?.aborted) run.end();
    signal?.addEventListener("abort", () => run.end(), { once: true });
    return run;
  };
  // ─── Count (INV-7) ───────────────────────────────────────────────────────────
  /**
   * Whether this path tells that its row is in no ticked group beside it. One that ends where the adapter
   * sent no such group may be written in another way than its keys (`normaliseGroupKey` is missing).
   */
  const isPlaced = (path: PathKey | null): boolean => {
    const at = ancestorOrSelfKeys(path ?? ROOT_PATH_KEY).find((k) => !k || groupTree.group(k))!;
    return at === path || ![...get().rules.keys()].some((rule) => isAncestorKey(at, rule));
  };
  const count = (): SelectionCount => {
    const selection = get();
    if (recount?.selection === selection) return { value: recount.value, precision: "exact" };
    const { totalCount } = ctx.capabilities();
    const { count: rowCount, sure } = query.isGrouped()
      ? { count: fetch.groupedTotal(), sure: !rootStale }
      : fetch.matches();
    const total = totalCount === "none" ? null : (rowCount ?? null);
    const result = countOf(selection, total, version);
    const { base } = selection;
    const described = needsMaterialisation(selection);
    const exact =
      !described ||
      (totalCount === "exact" &&
        (base === "none" || (sure && !fetch.isOutdated())) &&
        // The ids of an initial state are not known before the grid starts.
        known.size === selection.include.size + selection.exclude.size &&
        [...known.values()].every(({ seenAt }) => seenAt >= staleAt) &&
        [...selection.include.values(), ...selection.exclude.values()].every(isPlaced));
    // While a change waits an action may get other rows than the list on screen has.
    const holds = exact && !ctx.deferred?.doubtsCount(described ? undefined : selection.include);
    return holds || result.precision !== "exact" ? result : { ...result, precision: "approximate" };
  };

  // ─── Requests ────────────────────────────────────────────────────────────────
  const restartRequests = (): void => {
    for (const run of runs) run.end();
    requests?.abort();
    requests = undefined;
  };
  /** Finds the group of every lost id; false when a request failed. */
  const resolvePaths = async (signal: AbortSignal): Promise<boolean> => {
    const adapter = ctx.adapter();
    for (;;) {
      // During a refresh the view may still show where they are.
      const due = landedAt >= staleAt ? [...lost] : [...lost].filter((id) => recorded(id) === null);
      const ids = due.slice(0, IDS_PER_REQUEST);
      if (ids.length === 0) break;
      const since = clock;
      const range = pageRange(adapter.capabilities, 0, ids.length);
      const answer = await fetch.aux("resolve-paths", "aux", signal, (s, reason) =>
        adapter.getRows(
          { filter: { kind: "id-in", ids }, range, ...rowShape(query.committed()) },
          { signal: s, reason },
        ),
      );
      if (signal.aborted || !answer.ok || answer.value.kind !== "flat") return false;
      const { rows: found, totalCount = 0 } = answer.value;
      noteAnswer(found, since);
      if (since < silentAt) continue;
      const returned = new Set(found.map(ctx.getRowId));
      // A server may answer with less than it was asked for; what it does not count is gone.
      const cutShort = found.length < totalCount && ids.some((id) => returned.has(id));
      for (const id of ids) {
        const own = known.get(id);
        if (own === undefined || returned.has(id) || cutShort || own.pathAt > since) continue;
        own.goneAt = since;
        lost.delete(id);
      }
    }
    setResolving(false);
    return true;
  };
  /** Asks which of the doubtful rows match the query; false when the request failed. */
  const checkMatches = async (signal: AbortSignal): Promise<boolean> => {
    const { pinnedTop = [], pinnedBottom = [] } = store.getSnapshot();
    const pinned = new Set([...pinnedTop, ...pinnedBottom].map(ctx.getRowId));
    for (const id of deps.topIds?.() ?? []) pinned.add(id);
    for (const id of told.keys()) {
      if (pinned.has(id) || slotOf(id)) continue;
      told.delete(id);
      doubts.delete(id);
    }
    for (const id of pinned) if (!told.has(id) && !isFresh(id)) doubts.add(id);
    const adapter = ctx.adapter();
    while (needsMaterialisation(get()) && doubts.size > 0) {
      const ids = [...doubts].slice(0, IDS_PER_REQUEST);
      for (const id of ids) doubts.delete(id);
      const { filter, computedColumns } = query.committed();
      const named: FilterExpr<TRow> = { kind: "id-in", ids };
      const answer = await fetch.aux("matches", "aux", signal, (s, reason) =>
        adapter.getRows(
          {
            filter: filter ? { kind: "and", children: [filter, named] } : named,
            range: pageRange(adapter.capabilities, 0, ids.length),
            ...(computedColumns && { computedColumns }),
          },
          { signal: s, reason },
        ),
      );
      if (signal.aborted || !answer.ok || answer.value.kind !== "flat") {
        for (const id of ids) doubts.add(id);
        return false;
      }
      const { rows: found, totalCount = 0 } = answer.value;
      const matching = new Set(found.map(ctx.getRowId));
      const cutShort = found.length < totalCount && ids.some((id) => matching.has(id));
      for (const id of ids) {
        // Patched since: asked again.
        if (doubts.has(id)) continue;
        if (cutShort && !matching.has(id)) doubts.add(id);
        else told.set(id, matching.has(id));
      }
      store.update((s) => ({ ...s }));
    }
    return true;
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
  /** Finds the groups of ids that nothing tells; group checkboxes wait for them (§8.4.4b). */
  const placeAll = (): void => {
    const { groupBy, include, exclude } = get();
    if (groupBy.length === 0) lost.clear();
    else {
      for (const ids of [include, exclude])
        for (const [id, path] of ids)
          if (path === null && (known.get(id)?.goneAt ?? -1) < silentAt) lost.add(id);
    }
    setResolving([...lost].some((id) => recorded(id) === null));
    ask();
  };
  /** Reads what nothing in the view tells, after a short delay: missing groups, an exact count. */
  const ask = (delay = ASK_DELAY_MS): void => {
    cancelTimer?.();
    const { selectionResolving, selection } = store.getSnapshot();
    if (!selectionResolving && lost.size === 0 && !needsMaterialisation(selection)) return;
    cancelTimer = deps.tasks.after(delay, async () => {
      const { signal } = (requests ??= new AbortController());
      if (!ctx.isLive()) return;
      again = asking === signal;
      if (again) return;
      asking = signal;
      const placed = (await resolvePaths(signal)) && (await checkMatches(signal));
      if (placed && !signal.aborted) await readCount(signal);
      if (asking !== signal) return;
      asking = undefined;
      if (signal.aborted) return;
      // Nothing else asks again on a quiet grid, and group checkboxes are waiting.
      retryMs = placed ? 0 : Math.min(MAX_RETRY_MS, retryMs * 2 || 1000);
      if (again) ask();
      else if (!placed) ask(retryMs);
    });
  };
  /** Rows may have come, gone or changed groups: what was counted no longer holds. */
  const outdate = (): void => {
    changedAt = clock += 1;
    version += 1;
    recount = undefined;
    rootStale = true;
  };

  // ─── Writing ─────────────────────────────────────────────────────────────────
  /** `added`: how many more rows are selected, when the view shows every row that changes. */
  const write = (
    next: Selection<TRow>,
    source: Source,
    selectionAnchorId = store.getSnapshot().selectionAnchorId,
    added?: number,
  ): void => {
    // The newest gesture counts; a live patch is none.
    if (source !== "patch") gesture?.end();
    const { selection: previous, selectionAnchorId: anchorId } = store.getSnapshot();
    const same = selectionsEqual(previous, next);
    if (same && selectionAnchorId === anchorId) return;
    // Before the publication, so that its listeners read it: the server's count moves with the rows.
    if (!same && added !== undefined && recount?.selection === previous) {
      recount = { selection: next, value: recount.value + added };
    }
    // This too: a count is only exact about ids that are known.
    if (!same) retain(next);
    store.update((s) => ({ ...s, selection: same ? previous : next, selectionAnchorId }));
    if (same) return;
    if (lost.size === 0) setResolving(false);
    events.selectionChange.emit({ selection: next, previousSelection: previous, source });
  };
  const forgetAnchor = (): void => store.mutate((s) => void (s.selectionAnchorId = undefined));

  const setRows = (
    all: readonly string[],
    on: boolean,
    o: SelectRowsOptions = {},
  ): AdapterResult<void> => {
    if (deps.isDestroyed()) return destroyed();
    const given = all.filter(isRow);
    const ids = [...new Set(given)];
    // Only lines were given: nothing is changed.
    if (ids.length === 0 && (!o.replace || all.length > 0)) return ok(undefined);
    if (ids.length === 0) forgetAnchor();
    const refs = ids.map((id) => ({ id, parent: pathOf(id), unsure: on && !isVouched(id) }));
    const from = o.replace ? none() : get();
    const anchorId = o.anchorId ?? given.at(-1);
    if (anchorId !== undefined) setAnchor(anchorId);
    const changed = refs.filter(({ id, parent }) => isSelected(from, id, parent) !== on).length;
    const added = on ? changed : -changed;
    write(
      setIds(from, refs, on),
      "api",
      anchorId,
      !o.replace && ids.every((id) => isFresh(id) && isVouched(id)) ? added : undefined,
    );
    if (refs.some(({ id, parent }) => parent === null || !isVouched(id))) placeAll();
    return ok(undefined);
  };
  /**
   * Select-all and a ticked group cover the rows of the query and forget the ids under them (I1), so
   * ticked rows that the filter hides are no longer selected: says which.
   */
  const noteHidden = async (before: Selection<TRow>): Promise<void> => {
    const { filter } = scopeNow();
    const dropped = [...before.include.keys()].filter((id) => !has(id) && !isFresh(id));
    if (filter === undefined || dropped.length === 0) return;
    const adapter = ctx.adapter();
    const { signal } = new AbortController();
    const shown =
      adapter.matches &&
      ctx.isLive() &&
      (await fetch.aux("matches", "aux", signal, (s) =>
        adapter.matches!({ query: query.committed(), ids: dropped, signal: s }),
      ));
    // Without an answer each of them may be hidden.
    const ids = dropped.filter((id) => !has(id) && !(shown && shown.ok && shown.value.has(id)));
    if (ids.length > 0) events.selectionNarrowed.emit({ dropped: ["ids"], ids });
  };

  const destroyed = (): AdapterResult<void> => destroyedErr();

  /** Why the filter of a selection cannot say one of its groups. */
  const ruleMisfit = (rules: Selection<TRow>["rules"]): string | undefined =>
    [...rules.values()].map(({ path }) => pathError(path)).find(Boolean);
  const pathError = (path: GroupPath): string | undefined =>
    pathMisfit(
      path.map(({ field, value }) => ({ field, key: value })),
      ctx,
    );
  /** Under the committed scope, with the paths the grid knows, and without lines. */
  const rehome = (s: Selection<TRow>, all = regrouped(s)): Selection<TRow> => {
    const include = new Map([...s.include].filter(([id]) => isRow(id)));
    const paths = [...include, ...s.exclude].flatMap(([id, path]) =>
      path === null || all ? [[id, pathOf(id)] as const] : [],
    );
    const here = { ...s, include, scope: scopeNow(), groupBy: groupByNow() };
    return repathIds(here, new Map(paths));
  };

  /** A saved selection under the committed query, and what of it could not be kept. */
  const restore = (saved: Selection<TRow>, widened: boolean) => {
    const { base, rules, include, source } = saved;
    const dropped: SelectionDroppedPart[] = [];
    const holds =
      !widened &&
      source === sourceOf(ctx.adapter()) &&
      sameScope(saved.scope, scopeNow()) &&
      (rules.size === 0 || !regrouped(saved)) &&
      (base === "none" || ctx.capabilities().selectAllAcrossPages);
    if (!holds && base === "all") dropped.push("base");
    if (!holds && rules.size > 0) dropped.push("rules");
    // Only ticked ids mean the same rows under any query (I4).
    const kept = dropped.length > 0 ? fromIds<TRow>(include.keys()) : { ...saved };
    delete kept.source;
    // Counts and groups of another session say nothing about this one.
    const uncounted = [...kept.rules].map(([k, r]) => [k, { ...r, dataVersion: -1 }] as const);
    return { selection: rehome({ ...kept, rules: new Map(uncounted) }, true), dropped };
  };

  /** See `change`; `lost`: what was not kept, and why. */
  const apply = (
    changedFacets: readonly QueryFacet[],
    saved?: Selection<TRow>,
    widened = false,
  ): { readonly announce: () => void; readonly lost: SelectionNarrowedEvent | undefined } => {
    const previous = get();
    // Only the order of the groups changed: the same groups, and the same rows in them.
    const moved = regrouped(previous);
    const facets = changedFacets.map((facet) => (facet === "groupBy" && !moved ? "sort" : facet));
    const next = saved
      ? restore(saved, widened)
      : onQueryChange(previous, facets, scopeNow(), groupByNow(), policy, (id) => {
          const row = known.get(id)?.row;
          return row === undefined ? "pending" : pathOfRow(row);
        });
    let { selection } = next;
    const dropped = [...next.dropped];
    // Whatever the policy says, and also for a saved one: only ticked ids mean the same rows.
    const isReservedNow = needsMaterialisation(selection) && deps.scopeError() !== undefined;
    // Without the group that it leaves out, a select-all would have more rows: both go.
    const undescribed = isReservedNow || ruleMisfit(selection.rules) !== undefined;
    if (undescribed) {
      if (selection.base === "all") dropped.push("base");
      if (selection.rules.size > 0) dropped.push("rules");
      const { include, scope, groupBy } = selection;
      selection = { ...empty<TRow>(scope, groupBy), include };
    }
    const narrowed = dropped.some((part) => part !== "range");
    // Of any source: which rows it stands for cannot be said.
    const hasReserved = saved !== undefined && isReserved(saved);
    const isOther = saved !== undefined && !hasReserved && saved.source !== sourceOf(ctx.adapter());
    const lostParts = narrowed
      ? {
          dropped,
          ...(isOther
            ? { reason: "other-source" as const }
            : (isReservedNow || hasReserved) && {
                reason: "search-or-params" as const,
              }),
        }
      : undefined;
    const scoped =
      saved !== undefined ||
      facets.some((facet) => facet === "filter" || facet === "search" || facet === "params");
    const changed = saved
      ? !selectionsEqual(previous, selection)
      : narrowed || (scoped && needsMaterialisation(previous));
    if (changed) store.mutate((s) => void (s.selection = selection));
    else amend(selection, true);
    if (scoped) {
      told.clear();
      doubts.clear();
      outdate();
    }
    restartRequests();
    const announce = (): void => {
      retain();
      // The group was read from a copy that a refresh did not confirm.
      if (moved) for (const [id, own] of known) if (own.wholeAt < silentAt) lost.add(id);
      if (changed) {
        const source = saved && !narrowed ? "state" : "view-change";
        events.selectionChange.emit({ selection, previousSelection: previous, source });
      }
      if (lostParts) events.selectionNarrowed.emit(lostParts);
      placeAll();
    };
    return { announce, lost: lostParts };
  };

  const self: ScopedSelectionStore<TRow> = {
    save() {
      const selection = get();
      const saved = serialize(selection);
      return needsMaterialisation(selection)
        ? { ...saved, source: sourceOf(ctx.adapter()) }
        : saved;
    },
    start() {
      restartRequests();
      // No patch was heard while the grid did not run: what lands now tells.
      if (ctx.adapter().subscribe) self.countsStale();
      retain();
      placeAll();
      if (owed) events.selectionNarrowed.emit(owed);
      owed = undefined;
    },
    halt: restartRequests,
    announced(patch, waits) {
      // At once: the queue applies it with the next frame, and a count said to be exact is wrong now.
      if (!patch || ctx.named(patch, true)) outdate();
      // An action gets the rows of the server, so a sum of before is not theirs any more.
      else if (waits) changedAt = clock += 1;
      for (const run of runs) {
        // Anything may be different, and nobody said what.
        if (!patch || patch.kind === "group-update") run.end(rowsChanged());
        else if (patch.kind === "row-delete") {
          // One that is on display is no row of a gap.
          run.gone.set(patch.rowId, slotOf(patch.rowId) === undefined);
        } else {
          // A whole row may also have another place in an order of the server that no sort names.
          const shapes = ctx.named(patch) ? 2 : +(patch.kind === "row-update");
          run.moved ||= shapes > 0 && patch.kind !== "row-insert";
          run.heard.set(patch.rowId, Math.max(shapes, run.heard.get(patch.rowId) ?? 0));
        }
      }
    },
    countsStale(heard) {
      if (!heard) self.announced();
      outdate();
      staleAt = clock;
      if (!heard) {
        silentAt = clock;
        for (const id of told.keys()) doubts.add(id);
        if (query.isGrouped()) for (const id of known.keys()) lost.add(id);
      }
      ask();
    },
    noteRows(landed, scope) {
      landedAt = clock += 1;
      sample ??= landed[0];
      if (sample) {
        for (const patch of unread.values()) {
          const own = known.get(patch.rowId);
          if (own && !own.row && isNewId(patch, sample)) dropRenamed(patch.rowId);
        }
        unread.clear();
      }
      const found: (readonly [string, PathKey])[] = [];
      for (const row of landed) {
        const id = ctx.getRowId(row);
        const own = known.get(id);
        if (own === undefined) continue;
        const at = clock;
        // The same row again, as after a filter, changes no figure.
        if (!deepValueEquals(own.row, row)) heldAt = clock;
        Object.assign(own, { row, rowAt: at, wholeAt: at, pathAt: at, seenAt: at });
        found.push([id, scope ?? pathOfRow(row)]);
      }
      place(found);
      ask();
    },
    noteGroups(scope, groups) {
      if (fetch.isOutdated()) return;
      landedAt = clock;
      if (scope === ROOT_PATH_KEY) rootStale = false;
      const nodes = groups.map((pathKey) => {
        const { rowCount } = groupTree.tree().countsOf(pathKey)!;
        return { pathKey, rowCount, dataVersion: version };
      });
      amend(refreshCounts(get(), nodes));
      ask();
    },
    notePatch(patch) {
      changedAt = clock += 1;
      const selection = get();
      if (patch.kind === "group-update") {
        const { pathKey, rowCount } = patch;
        if (rowCount === undefined) return;
        // The groups above and below it may have other counts too, and nobody told.
        self.countsStale();
        amend(refreshCounts(selection, [{ pathKey, rowCount, dataVersion: version }]));
        return;
      }
      const { rowId, kind } = patch;
      if (ctx.named(patch, true)) {
        if (told.has(rowId) || slotOf(rowId)) {
          told.set(rowId, told.get(rowId));
          doubts.add(rowId);
        }
        // It may have left the query: the next total is then without it already.
        const own = selection.exclude.has(rowId) ? known.get(rowId) : undefined;
        if (own) own.seenAt = -1;
        outdate();
        if (!query.isGrouped()) ask();
      }
      if (kind === "row-delete") self.pruneDeleted(rowId);
      else if (kind !== "row-move") {
        const own = known.get(rowId);
        if (own === undefined) return;
        own.rowAt = clock;
        const row =
          kind !== "cell-update"
            ? patch.row
            : own.row && { ...own.row, [patch.field]: patch.value };
        if (row) {
          if (ctx.getRowId(row) !== rowId) return dropRenamed(rowId);
        } else if (kind === "cell-update") {
          if (!sample) unread.set(`${rowId}\u0000${patch.field}`, patch);
          else if (isNewId(patch, sample)) return dropRenamed(rowId);
        }
        own.row = row;
        if (kind !== "cell-update") {
          Object.assign(own, { wholeAt: clock, pathAt: clock });
          place([[rowId, pathOfRow(patch.row)]]);
          return;
        }
        if (!selection.groupBy.includes(patch.field)) return;
        own.pathAt = clock;
        place([[rowId, own.row ? pathOfRow(own.row) : null]]);
        if (!own.row) placeAll();
      }
    },
    pruneDeleted(rowId) {
      if (store.getSnapshot().selectionAnchorId === rowId) forgetAnchor();
      if (has(rowId)) write(removeIds(get(), [rowId]), "patch");
    },
    onQueryCommitted: (commit) => self.change(commit)(),
    read: parse,
    init(raw, widened) {
      const saved = parse<TRow>(raw);
      const { lost: narrowed } = apply([], saved.ok ? saved.value : undefined, widened);
      owed = saved.ok ? narrowed : { dropped: ["base", "rules", "ids"] };
    },
    change({ facets, filterChanged }, saved, widened) {
      // Another expression of a computed column that the filter reads is another filter.
      const isSaid = facets.some((f) => f === "filter" || f === "search" || f === "params");
      const read = filterChanged && !isSaid ? [...facets, "filter" as const] : facets;
      return apply(read, saved, widened).announce;
    },
    exportPayload() {
      if (store.getSnapshot().rangeResolving) return err(rangePending());
      const selection = get();
      const { base, rules, include, exclude } = selection;
      const filter = toFilter(selection);
      // Never sent: a server takes "no filter" for every row.
      if (filter.kind === "false") return invalid(NO_ROW_SELECTED);
      if (filter.idsOnly) {
        return ok({ selection: { kind: "explicit", rowIds: [...include.keys()] } });
      }
      if (base === "all" && rules.size + include.size === 0) {
        return ok({ selection: { kind: "all-matching", excludedRowIds: [...exclude.keys()] } });
      }
      return ctx.capabilities().exportSelectionFilter
        ? ok({ selectionFilter: filter })
        : invalid("Adapter cannot export a selection that contains whole groups.");
    },
    api: {
      getSelection: () => get(),
      getSelectionCount: count,
      isRowSelected(id) {
        const selection = get();
        const path = selection.rules.size > 0 ? pathOf(id) : null;
        // A select-all is about the rows of the query (INV-6).
        const isIn = selection.include.has(id) || told.get(id) !== false;
        return isIn && isSelected(selection, id, path) && isRow(id);
      },
      getSelectedRows() {
        const ids = [...get().include.keys()];
        return {
          rows: ids.map((id) => known.get(id)?.row).filter((row) => row !== undefined),
          missingIds: ids.filter((id) => known.get(id)?.row === undefined),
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
          const refused = deps.scopeError();
          if (refused) return err(refused);
          if (!sameScope(next.scope, scopeNow()) || (next.rules.size > 0 && regrouped(next))) {
            return invalid("The selection must be described under the active filter and groupBy.");
          }
          const misfit = ruleMisfit(next.rules);
          if (misfit) return invalid(misfit);
        }
        write(rehome(next), "api");
        placeAll();
        return ok(undefined);
      },
      selectAllMatching() {
        if (!deps.isDestroyed()) query.flush();
        const before = get();
        const result = self.api.setSelection(selectAll(none()));
        void noteHidden(before);
        return result;
      },
      setSelectionPolicy(next) {
        if (deps.isDestroyed()) return destroyed();
        policy = { ...policy, ...next };
        return ok(undefined);
      },
      getSelectionPolicy: () => policy,
      selectRows: (ids, o) => setRows(ids, true, o),
      deselectRows: (ids) => setRows(ids, false),
      clearSelection: () => self.api.selectRows([], { replace: true }),
    },
  };
  registerSelectionHost(self.api, {
    ...deps,
    pathError,
    row: (id) => known.get(id)?.row,
    isCertain: (id) => (known.get(id)?.wholeAt ?? -1) >= silentAt && !ctx.deferred?.doubtsRow(id),
    now: () => clock,
    changedAt: () => changedAt,
    heldAt: () => heldAt,
    areGroupsCurrent: () => !rootStale,
    version: () => version,
    noteAnswer,
    noteHidden,
    slotOf,
    endpoint,
    anchor() {
      const { selectionAnchorId: rowId } = store.getSnapshot();
      const slot = rowId === undefined ? undefined : (slotOf(rowId) ?? anchored?.slot);
      return slot && anchored && { rowId: rowId!, queryKey: anchored.queryKey, ...slot };
    },
    startRange,
    cancelRange: () => gesture?.end(),
    prune(missing, since) {
      const ids = missing.filter((id) => get().include.has(id) && known.get(id)!.rowAt <= since);
      if (ids.length === 0) return;
      write(removeIds(get(), ids), "api");
      events.selectionPruned.emit({ ids });
      ask();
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
