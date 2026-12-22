/**
 * Child (tree) rows of a data row (master plan §7.2, §8.7, D-25): which parents are expanded, the
 * lines `adapter.getChildren` answered (an LRU per parent) and the render rows that sit under a
 * parent, inside its virtualizer slot. Child rows are outside the Query: not selectable, summed,
 * counted, filtered or sorted.
 *
 * Requests follow the rules of the blocks (`fetch/flights.ts`): the lines of the expanded parents on
 * display are wanted, everything else is dropped. The published window decides, so there is one place
 * that asks, whatever changed: a toggle, a scroll, a landing, a refresh, a patch or a start.
 */
import { err, gridError, ok, type AdapterResult, type GridError } from "../adapter/errors";
import type { Query } from "../adapter/query";
import type { BlockScope } from "../fetch/block-cache";
import { createFlights, singleRequest, type Flight } from "../fetch/flights";
import {
  getChildRowId,
  type ChildRenderRow,
  type DataRenderRow,
  type RenderRow,
} from "../grid/render-row";
import type { ChildRows, ChildRowsDeps, ChildRowsModel } from "./child-rows-model";

export interface ChildRowsOptions {
  /** Parents whose lines stay cached (default 50, D-25). Expanded parents are never dropped. */
  readonly maxParents?: number;
}

interface Entry<TRow> {
  /** The lines by row id, once they landed; kept while they are read again, and if that fails. */
  rows?: ReadonlyMap<string, TRow> | undefined;
  error?: GridError | undefined;
  /** The number of lines the parent declared when they were asked for. */
  count?: number;
  /** The answer had another number of lines: which ones. */
  odd?: string | undefined;
  /** A refresh came after them, or a patch of the parent that they do not agree with. */
  outdated?: boolean;
  /** The view key they were asked under (diagnostics). */
  viewKey?: string;
}

const STATUS = "children:";
const scopeOf = (parentId: string): BlockScope => `${STATUS}${parentId}` as BlockScope;
const parentIn = (flight: Flight): string => flight.scope.slice(STATUS.length);

const createChildRows = <TRow>(deps: ChildRowsDeps<TRow>, maxParents: number): ChildRows<TRow> => {
  const { ctx, fetch, groupTree } = deps;
  const { flightDeps } = fetch;
  // Every request here has a cause of its own: a count, a refresh, a patch or a call of the app.
  const flights = createFlights<TRow>(flightDeps, Infinity);
  const entries = new Map<string, Entry<TRow>>();
  const open = new Set<string>();
  /** Expanded parents that have no lines any more. They keep their expansion (INV-19). */
  const barren = new Set<string>();
  const lines = new Map<string, { readonly parentId: string; readonly row: TRow }>();
  /** The render rows under each parent, built on demand. */
  const views = new Map<string, readonly ChildRenderRow<TRow>[]>();
  /** Parents that a live patch changed while their lines were on the way. */
  const patchedMeanwhile = new Set<string>();
  let version = 0;
  let touched = false;

  /** A loaded parent row. */
  const loadedRow = (rowId: string): TRow | undefined =>
    deps.query.isGrouped() ? groupTree.row(rowId) : fetch.cache.row(rowId);
  /** Publishes the rows and loads what they revealed. */
  const publish = (): void => {
    deps.projection().republish();
    fetch.demand();
  };
  const countOf = (row: TRow | undefined): number => {
    const adapter = ctx.adapter();
    if (row === undefined || adapter.getChildren === undefined) return 0;
    return adapter.childCount?.(row) ?? (row as { childCount?: number }).childCount ?? 0;
  };
  const inFlight = (parentId: string): Flight | undefined => {
    for (const flight of flights.all) if (parentIn(flight) === parentId) return flight;
    return undefined;
  };
  const resize = (parentId: string): void => {
    version += 1;
    views.delete(parentId);
    groupTree.syncChildren(parentId);
  };
  /** Asking for these lines again is not a duplicate (D-3). */
  const noteRefetchable = (parentId: string, { viewKey }: Entry<TRow>): void => {
    if (viewKey !== undefined) flightDeps.noteRefetchable(viewKey, scopeOf(parentId), 0);
  };
  const forgetLines = (parentId: string): void => {
    for (const rowId of entries.get(parentId)?.rows?.keys() ?? []) lines.delete(rowId);
  };
  /** The ids of lines in the grid. An id that one answer repeats gets a mark, so none shows twice. */
  const byId = (parentId: string, rows: readonly TRow[]): ReadonlyMap<string, TRow> => {
    const out = new Map<string, TRow>();
    for (const row of rows) {
      let rowId = getChildRowId(parentId, ctx.getRowId(row));
      while (out.has(rowId)) rowId += "'";
      out.set(rowId, row);
    }
    return out;
  };
  /** Forgets the lines of a parent and aborts their request. */
  const drop = (parentId: string): void => {
    const flight = inFlight(parentId);
    if (flight) flights.drop([flight]);
    const entry = entries.get(parentId);
    if (!entry) return;
    noteRefetchable(parentId, entry);
    forgetLines(parentId);
    entries.delete(parentId);
    resize(parentId);
  };
  /** Marks a parent as the one used last, and frees the collapsed ones over the limit. */
  const touch = (parentId: string, entry: Entry<TRow>): void => {
    entries.delete(parentId);
    entries.set(parentId, entry);
    for (const id of entries.keys()) {
      if (entries.size <= maxParents) break;
      if (!open.has(id)) drop(id);
    }
  };

  /** Asks again after a failure: lines that are still there stay meanwhile. */
  const askAgain = (parentId: string): void => {
    const entry = entries.get(parentId);
    if (!entry?.rows) return drop(parentId);
    entry.error = undefined;
    entry.outdated = true;
    resize(parentId);
  };

  const request = (parentId: string, count: number): void => {
    const entry = entries.get(parentId) ?? {};
    if (entry.outdated || entry.count !== undefined) noteRefetchable(parentId, entry);
    touch(parentId, entry);
    patchedMeanwhile.delete(parentId);
    const viewKey = flightDeps.query.rowKey();
    const settle = (error?: GridError): void => {
      Object.assign(entry, { error, outdated: false, count, viewKey });
      resize(parentId);
    };
    const refreshed = entry.outdated
      ? ({ kind: "refresh", mode: "revalidate" } as const)
      : undefined;
    flights.issue({
      cache: singleRequest(() => true),
      scope: scopeOf(parentId),
      run: { first: 0, count: 1, priority: "interactive" },
      reason: { kind: "row-children", parentId },
      ...(refreshed ? { planReason: { ...refreshed, source: "api" } } : {}),
      wants: "flat",
      query: () => ({ range: { kind: "offset", offset: 0, limit: count } }) as Query<TRow>,
      options: {
        async send(signal) {
          const answer = await ctx.adapter().getChildren!(parentId, { signal });
          return answer.ok ? ok({ kind: "flat", rows: [...answer.value] }) : answer;
        },
      },
      apply: (_flight, answer) => {
        if (answer.kind !== "flat") return;
        forgetLines(parentId);
        entry.rows = byId(parentId, answer.rows);
        for (const [rowId, row] of entry.rows) lines.set(rowId, { parentId, row });
        settle();
        // The parent was patched meanwhile: lines that were read between two changes of it may be of
        // neither. They are read again when their number is not the one it declares now, unless the
        // answer before this one said the same: then the parent declares a wrong number.
        const row = loadedRow(parentId);
        const declared = row === undefined ? count : countOf(row);
        const odd = declared === entry.rows.size ? undefined : `${entry.rows.size}/${declared}`;
        if (patchedMeanwhile.has(parentId) && odd !== undefined && odd !== entry.odd) {
          entry.outdated = true;
          noteRefetchable(parentId, entry);
        }
        entry.odd = odd;
      },
      landed() {
        publish();
        flightDeps.idle();
      },
      fail(_flight, error) {
        settle(error);
        publish();
      },
    });
  };

  const isShown = (parentId: string): boolean => open.has(parentId) && !barren.has(parentId);
  const below: ChildRows<TRow>["below"] = (parentId, level) => {
    if (!isShown(parentId)) return [];
    const cached = views.get(parentId);
    if (cached?.[0]?.level === level + 1) return cached;
    const base = { kind: "child", parentRowId: parentId, level: level + 1 } as const;
    const { rows, error } = entries.get(parentId) ?? {};
    const view: ChildRenderRow<TRow>[] = [];
    for (const [rowId, row] of rows ?? []) {
      view.push({ ...base, rowId, row, posInSet: view.length + 1, setSize: rows!.size });
    }
    // Lines stay when reading them again fails, like data rows; the offer to retry follows them.
    if (error || view.length === 0) {
      const status = error ? "error" : rows ? "empty" : "loading";
      view.push({ ...base, rowId: STATUS + parentId, status });
    }
    views.set(parentId, view);
    return view;
  };

  const mark = (row: DataRenderRow<TRow>): DataRenderRow<TRow> => {
    const count = countOf(row.row);
    const expanded = open.has(row.rowId);
    if (count > 0) {
      return row.tree?.count === count && row.tree.expanded === expanded
        ? row
        : { ...row, tree: { count, expanded } };
    }
    if (row.tree === undefined) return row;
    const { tree: _gone, ...plain } = row;
    return plain;
  };

  /** Follows parents that lost their lines, or have lines again. True when a slot changed. */
  const followCounts = (): boolean => {
    let changed = false;
    for (const parentId of open) {
      const row = loadedRow(parentId);
      if (row === undefined || countOf(row) > 0 !== barren.has(parentId)) continue;
      if (!barren.delete(parentId)) barren.add(parentId);
      resize(parentId);
      changed = true;
    }
    return changed;
  };

  const published = (): void => {
    if (open.size === 0 && flights.all.size === 0) return;
    if (followCounts()) {
      publish(); // comes back here
      return;
    }
    if (!ctx.isLive()) return;
    const rows = deps.projection().window();
    const onDisplay = new Set(
      rows.map((row) => ("parentRowId" in row ? row.parentRowId : row.rowId)),
    );
    const start = rows[0] && deps.projection().indexOf(rows[0].rowId);
    /** Within one window of the rows on display: a small scroll back costs nothing. */
    const isNear = (parentId: string): boolean => {
      if (onDisplay.has(parentId)) return true;
      const at = deps.projection().indexOf(parentId);
      if (at === undefined || start === undefined) return false;
      return at >= start - rows.length && at < start + 2 * rows.length;
    };
    const gone = [...flights.all].filter((flight) => {
      const parentId = parentIn(flight);
      return !isShown(parentId) || loadedRow(parentId) === undefined || !isNear(parentId);
    });
    if (gone.length > 0) {
      flights.drop(gone);
      // A refresh may have waited for them; it must not start inside this publication.
      queueMicrotask(() => flightDeps.idle());
    }
    if (fetch.passing()) return;
    for (const parentId of onDisplay) {
      if (parentId === undefined || !isShown(parentId) || inFlight(parentId)) continue;
      const count = countOf(loadedRow(parentId));
      const entry = entries.get(parentId);
      if (count > 0 && (entry?.outdated || entry?.count !== count)) request(parentId, count);
    }
  };

  const destroyed = (): AdapterResult<void> | undefined =>
    deps.isDestroyed() ? err(gridError("lifecycle", "Grid has been destroyed.")) : undefined;

  const parentOf = (rowId: string): string | undefined =>
    lines.get(rowId)?.parentId ??
    (rowId.startsWith(STATUS) ? rowId.slice(STATUS.length) : undefined);
  const childRowCount = (): number | undefined => {
    if (ctx.adapter().getChildren === undefined) return undefined;
    let total = 0;
    for (const parentId of open) {
      if (!isShown(parentId) || deps.projection().indexOf(parentId) === undefined) continue;
      const { rows, error } = entries.get(parentId) ?? {};
      if (rows === undefined && error === undefined) return -1;
      total += (rows?.size ?? 0) + (error ? 1 : 0) || 1;
    }
    return total;
  };

  return {
    version: () => version,
    active: () => touched,
    mark,
    place(rows) {
      return rows.flatMap((row, i): readonly RenderRow<TRow>[] => {
        const own = row.kind === "data" ? mark(row) : row;
        if (row.kind !== "detail" && rows[i + 1]?.kind === "detail") return [own];
        const parentId = row.kind === "detail" ? row.parentRowId : row.rowId;
        return parentId !== undefined && isShown(parentId) ? [own, ...below(parentId, 0)] : [own];
      });
    },
    below,
    parentOf,
    row(rowId) {
      const line = lines.get(rowId);
      // A parent filtered out or evicted takes its lines with it (E-139).
      return line && isShown(line.parentId) && loadedRow(line.parentId) !== undefined
        ? line.row
        : undefined;
    },
    serverRange(range, walk) {
      if (!touched || deps.query.isGrouped()) return range;
      const offsetOf = (index: number): number => {
        let offset = index;
        walk((block, rows, start) => {
          if (index < start) return false;
          const inside = rows.slice(0, index - start + 1);
          offset = block.start + inside.filter((row) => row.kind === "data").length - 1;
          // Past this block: as many rows after its last one.
          offset += index - start + 1 - inside.length;
          return index >= start + rows.length;
        });
        return offset;
      };
      return {
        firstIndex: offsetOf(range.firstIndex),
        lastIndex: offsetOf(range.lastIndex),
        firstVisibleIndex: offsetOf(range.firstVisibleIndex),
        lastVisibleIndex: offsetOf(range.lastVisibleIndex),
      };
    },
    published,
    patched(rowId, row) {
      const shown = deps
        .projection()
        .window()
        .find((r) => r.rowId === rowId);
      const before = shown?.kind === "data" ? (shown.tree?.count ?? 0) : undefined;
      if (inFlight(rowId)) patchedMeanwhile.add(rowId);
      // The next plan shows it: many patches of a frame cost one.
      if (open.has(rowId) || (before !== undefined && before !== Math.max(0, countOf(row)))) {
        fetch.demand();
      }
    },
    outdate() {
      flights.abortAll();
      for (const [parentId, entry] of entries) {
        entry.outdated = true;
        noteRefetchable(parentId, entry);
      }
    },
    restarting: () => flights.restarting(flightDeps.query.rowKey()),
    reset(kind) {
      // Lines are not part of the Query: a sort or filter change keeps them.
      flights.abortAll();
      if (kind === "adapter-swap") {
        open.clear();
        barren.clear();
      }
      if (kind === "adapter-swap" || kind === "refresh") {
        for (const parentId of entries.keys()) drop(parentId);
      }
    },
    halt: () => flights.abortAll(),
    api: {
      toggleChildren(parentId, expanded = !open.has(parentId)) {
        const guard = destroyed();
        if (guard) return guard;
        if (expanded === open.has(parentId)) return ok(undefined);
        if (expanded) {
          if (countOf(loadedRow(parentId)) <= 0) {
            return err(
              gridError("validation", `toggleChildren: "${parentId}" is not a loaded parent row.`),
            );
          }
          open.add(parentId);
          touched = true;
          const entry = entries.get(parentId);
          if (entry) touch(parentId, entry);
          // Opening it again asks again.
          if (entry?.error) askAgain(parentId);
        } else {
          open.delete(parentId);
          barren.delete(parentId);
        }
        resize(parentId);
        publish();
        return ok(undefined);
      },
      retryChildren(parentId) {
        const guard = destroyed();
        if (guard) return guard;
        if (entries.get(parentId)?.error === undefined) return ok(undefined);
        askAgain(parentId);
        publish();
        return ok(undefined);
      },
      invalidateRow(rowId) {
        const guard = destroyed();
        if (guard) return guard;
        if (!entries.has(rowId)) return ok(undefined);
        drop(rowId);
        publish();
        return ok(undefined);
      },
      getChildRowsState(parentId) {
        const { rows, error, outdated } = entries.get(parentId) ?? {};
        const count = rows?.size ?? 0;
        if (inFlight(parentId)) return { status: "loading", count };
        if (error) return { status: "error", count };
        if (rows) return { status: outdated ? "stale" : "ready", count };
        return open.has(parentId) ? { status: "unloaded", count } : undefined;
      },
      _childRowCount: childRowCount,
      _groupedRowCount: () => (childRowCount() === -1 ? -1 : groupTree.api._groupedRowCount()),
      _parentGroupId: (rowId) => parentOf(rowId) ?? groupTree.api._parentGroupId(rowId),
    },
  };
};

/**
 * Child (tree) rows: `createGrid({ childRows: childRows() })`. The lines come from
 * `adapter.getChildren`. A grid without it does not bundle them.
 */
export const childRows = ({ maxParents = 50 }: ChildRowsOptions = {}): ChildRowsModel => ({
  create: (deps) => createChildRows(deps, maxParents),
});
