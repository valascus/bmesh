import type { ReactNode } from "react";
import {
  memo,
  startTransition,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { flushSync } from "react-dom";
import { headerRowsOf } from "@bmesh/core/internal";
import {
  type GridSnapshot,
  type GroupTreeNodeStatus,
  type NormalizedColumn,
  type RenderRow,
} from "@bmesh/core";
import { resolveGridRole } from "../../aria/aria-attrs";
import { columnTypeOf, visibleColumnsOf } from "../../columns/column-facts";
import { useCustomRenderers } from "../../hooks/use-grid-api-context";
import { shallowEqual, useGridSelector, useSnapshotSelector } from "../../hooks/use-grid-selector";
import type { GridInteractionHandlers } from "../../interactions/use-grid-interactions";
import { useRowElementMap } from "../../intent/row-element-map";
import { createCellFit } from "../../rendering/cell-fit";
import { usesClock, watchDay } from "../../rendering/day-change";
import type { RowAria } from "../../rendering/row-composer";
import { gridSourceOf, type GridSelectorState, type StructureView } from "../../store/grid-source";
import type { BMeshSlots, DetailRendererContext } from "../../types/bmesh-props";
import { DetailRow } from "../detail-row";
import { ChildStatusRow } from "./child-rows";
import { createGroupRowEnv, GroupRow } from "../group-row";
import {
  mainPrefixOf,
  useHorizontalColumnWindow,
  useScrollXController,
  visibleColumnRange,
} from "../horizontal-window";
import { isComponentColumn } from "./custom-cell";
import { canRetain, offsetOutside, useRetainedRow } from "./retained-rows";
import { rowTemplatesOf } from "./row-cells";
import {
  BodyContext,
  VirtualRow,
  type BodyContextValue,
  type BodyLayoutColumns,
  type RowRegistration,
} from "./virtual-row";
import { useInternalApi } from "../../internal-api";

export interface BodyRowsProps<TRow = unknown> {
  interactions: GridInteractionHandlers;
  prefetchColumns?: number | undefined;
  renderDetail?: ((context: DetailRendererContext<TRow>) => ReactNode) | undefined;
  detailRowMinHeight?: number | undefined;
  detailRowMaxHeight?: number | undefined;
  actionsDisplayMax?: number | undefined;
  requestConfirm?: BMeshSlots<TRow>["requestConfirm"] | undefined;
  renderGroupRow?: BMeshSlots<TRow>["renderGroupRow"] | undefined;
  renderChildRowsStatus?: BMeshSlots<TRow>["renderChildRowsStatus"] | undefined;
}

/** Load state of an expanded group's children, read off the row below it in the window. */
const childStatusOf = <TRow,>(
  row: Extract<RenderRow<TRow>, { kind: "group" }>,
  next: RenderRow<TRow> | undefined,
): GroupTreeNodeStatus => {
  if (!row.expanded) return "unloaded";
  return next?.kind === "placeholder" && next.level > row.group.level ? next.state : "ready";
};

/**
 * Visible-first commits (phase P2 §4.2, PF-MOUNT / PF-SCROLL). A row that enters the window
 * mounts only the columns the viewport shows (plus one each side). A "cold" commit (mount, a query
 * change, a jump: more than `COLD_ROWS` rows enter at once; a 1-row or 10-row scroll is never cold)
 * also leaves out the entering overscan rows. The fill brings the rest in idle time, a few rows per
 * commit, so input never waits for more than one short slice, and pauses for `FILL_DELAY_MS` after
 * any interaction. A horizontal scroll with unfilled rows mounts their columns synchronously, before
 * the frame paints, so h-scroll never meets a missing column.
 */
const FILL_DELAY_MS = 120;
/** Without a scroll the fill waits no longer than this: live patches may never pause. */
const FILL_LIMIT_MS = 1_000;
const FILL_SLICE_ROWS = 3;
const COLD_ROWS = 24;

/**
 * The one timer of the fill. During a scroll every frame puts the fill off, and a new timer each time
 * would be a cost of every frame: a timer that was put off runs once more instead, so the fill comes
 * after one to two delays without an event. `rested` runs when it does.
 */
const createFillClock = (rested: () => void) => {
  const canIdle = typeof requestIdleCallback === "function";
  let again: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let frame = 0;
  let idle = 0;
  const stop = (): void => {
    clearTimeout(timer);
    timer = undefined;
    cancelAnimationFrame(frame);
    if (canIdle) cancelIdleCallback(idle);
  };
  const wait = (delay: number, fill: () => void): void => {
    again = timer && (() => wait(delay, fill));
    if (again) return;
    stop();
    timer = setTimeout(() => {
      timer = undefined;
      if (again) return again();
      rested();
      if (!canIdle) fill();
      // Idle time can come between a commit and its paint: wait for the frame, then for idle.
      // One slice per frame: several would add up to one long layout.
      else frame = requestAnimationFrame(() => void (idle = requestIdleCallback(fill)));
    }, delay);
  };
  return { canIdle, stop, wait };
};

/** What a row of the window still waits for. Rows are filled by event handlers, never in render. */
interface SeenRow {
  /** Entered in a cold commit: left out while outside the visible rows and unfilled. */
  readonly cold: boolean;
  filled: boolean;
  /** Not in the document yet: a horizontal scroll does not need it. */
  skipped?: boolean;
}

/** Everything the body reads besides the structure; none of it moves on scroll. */
const selectBodyEnv = <TRow,>(snapshot: GridSnapshot<TRow>) => ({
  rowHeight: snapshot.viewport.rowHeight,
  // Rows that are not filled yet show the columns of this width.
  containerWidth: snapshot.viewport.containerWidth,
  // `aria-rowindex` of the first row (INV-18): after the header rows, the items that are being created and the
  // pinned rows.
  firstAriaRow:
    1 + headerRowsOf(snapshot) + (snapshot.drafts?.count ?? 0) + snapshot.pinnedTop.length,
  rowFormat: snapshot.rowFormat,
  locale: snapshot.locale,
  messages: snapshot.messages,
  noRows: snapshot.rows.length === 0 && /^(success|error)$/.test(snapshot.queryState.kind),
});

const selectTreeState = <TRow,>(state: GridSelectorState<TRow>) => ({
  expandedDetail: state.expansion.expandedDetail,
  grouped: state.groupBy.length > 0,
});

/**
 * The virtual window (D-5): rows keyed by row id from `structure.windowRowIds`. Re-renders only
 * when the structure (window ids, offsets, layout) or the column window changes; a same-window
 * scroll does not reach React. Also hosts the retained slot (the focused row outside the window,
 * INV-12 / E-31).
 */
const BodyRowsImpl = <TRow,>({
  interactions,
  prefetchColumns = 3,
  renderDetail,
  detailRowMinHeight,
  detailRowMaxHeight,
  actionsDisplayMax,
  requestConfirm,
  renderGroupRow,
  renderChildRowsStatus,
}: BodyRowsProps<TRow>) => {
  // Reads the live viewport during render (visible-first slices); must not be memoised.
  "use no memo";
  const api = useInternalApi<TRow>();
  const source = gridSourceOf(api);
  const rowMap = useRowElementMap();
  const registry = useCustomRenderers<TRow>();
  const structure: StructureView<TRow> = useSyncExternalStore(
    source.subscribeStructure,
    source.getStructure,
    source.getStructure,
  );
  const env = useSnapshotSelector(api, selectBodyEnv<TRow>, shallowEqual);
  const tree = useGridSelector(api, selectTreeState<TRow>, shallowEqual);
  const {
    layout,
    window: columnWindow,
    mainColumns,
  } = useHorizontalColumnWindow(api, prefetchColumns);
  const [rowRegistry] = useState(() => new Map<string, RowRegistration>());
  const [fit] = useState(createCellFit);
  const fitProbeRef = useRef<HTMLDivElement>(null);
  const { rows, firstIndex, startOffset, metrics: rowMetrics } = structure;
  const { rowHeight, firstAriaRow } = env;
  const childRows = api._childRowCount?.() !== undefined;
  const isTreegrid =
    childRows ||
    resolveGridRole({ hasDetailRows: renderDetail !== undefined, grouped: tree.grouped }) ===
      "treegrid";
  const allColumns = visibleColumnsOf(layout);
  const showsToday = allColumns.some(usesClock);
  useEffect(() => (showsToday ? watchDay(api) : undefined), [api, showsToday]);
  const treeColumnId = childRows
    ? allColumns.find((column) => {
        const type = columnTypeOf(column);
        return type !== "selection" && type !== "actions";
      })?.id
    : undefined;

  const detailParents = useMemo(() => {
    if (renderDetail === undefined) return undefined;
    const parents = new Set(tree.expandedDetail);
    for (const row of rows) if (row.kind === "detail") parents.add(row.parentRowId);
    return parents;
  }, [renderDetail, tree.expandedDetail, rows]);

  const retained = useRetainedRow(api, structure.windowRowIds);

  /** The aria of a row that stays is the same object, so a scroll changes that of no such row. */
  const knownAria = useMemo(
    () => new WeakMap<RenderRow<TRow>, RowAria>(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [firstAriaRow, isTreegrid, detailParents],
  );
  /** Structural aria per row id for the current structure (composer input). */
  const ariaById = useMemo(() => {
    const map = new Map<string, RowAria>();
    const add = (row: RenderRow<TRow>, absoluteIndex: number): void => {
      if (row.kind !== "data" && (row.kind !== "child" || row.status !== undefined)) return;
      if (row.rowId === undefined) return;
      let aria = knownAria.get(row);
      if (aria?.displayIndex !== absoluteIndex) {
        aria = {
          rowIndex: firstAriaRow + absoluteIndex,
          displayIndex: absoluteIndex,
          level: isTreegrid ? (row.level ?? 0) + 1 : undefined,
          posInSet: isTreegrid ? row.posInSet : undefined,
          setSize: isTreegrid ? row.setSize : undefined,
          expanded:
            row.kind === "data" && row.tree !== undefined
              ? row.tree.expanded
              : row.kind === "data"
                ? detailParents?.has(row.rowId)
                : undefined,
        };
        knownAria.set(row, aria);
      }
      map.set(row.rowId, aria);
    };
    rows.forEach((row, index) => add(row, firstIndex + index));
    if (retained) add(retained.row, retained.index);
    return map;
  }, [rows, retained, firstIndex, firstAriaRow, isTreegrid, detailParents, knownAria]);

  const layoutColumns = useMemo<BodyLayoutColumns<TRow>>(
    () => ({
      start: layout.visibleStart,
      main: mainColumns,
      end: layout.visibleEnd,
      totalMainCount: layout.visibleMain.length,
      mainFirstIndex: columnWindow.firstIndex,
    }),
    [layout, mainColumns, columnWindow.firstIndex],
  );

  // The pinned pane of the chevrons is React's.
  const textPanes = useMemo(() => {
    const isText = (columns: readonly NormalizedColumn<TRow>[]): boolean =>
      columns.every((column) => column.id !== treeColumnId && !isComponentColumn(column, registry));
    return {
      start: isText(layout.visibleStart),
      end: isText(layout.visibleEnd),
    };
  }, [layout, registry, treeColumnId]);

  const ariaRef = useRef(ariaById);
  ariaRef.current = ariaById;
  const ctx = useMemo<BodyContextValue<TRow>>(
    () => ({
      api,
      source,
      layoutColumns,
      offsets: columnWindow.offsets,
      widths: layout.widths,
      totalWidth: columnWindow.totalWidth,
      interactions,
      rowMap,
      registry,
      locale: env.locale,
      messages: env.messages,
      rowFormat: env.rowFormat,
      actionsDisplayMax,
      requestConfirm,
      rowRegistry,
      textPanes,
      templates: new Map(),
      fit,
      treeColumnId,
      // Read lazily: structural aria reaches mounted rows through the layout effect below.
      ariaOf: (rowId) => ariaRef.current.get(rowId),
    }),
    [
      api,
      source,
      layoutColumns,
      columnWindow.offsets,
      columnWindow.totalWidth,
      layout.widths,
      interactions,
      rowMap,
      registry,
      env.locale,
      env.messages,
      env.rowFormat,
      actionsDisplayMax,
      requestConfirm,
      rowRegistry,
      textPanes,
      fit,
      treeColumnId,
    ],
  );

  useLayoutEffect(() => {
    const probe = fitProbeRef.current;
    return probe === null ? undefined : fit.observe(probe);
  }, [fit]);
  // Runs after the rows' effects: cells of columns this commit mounted for the first time.
  // Later rows then start from templates that know those columns.
  useLayoutEffect(() => {
    if (fit.settle()) ctx.templates.clear();
  });

  // Push structural aria (INV-18 index, level, expanded) to mounted rows when it changes; the
  // composer writes it without re-rendering them.
  useLayoutEffect(() => {
    for (const [rowId, registration] of rowRegistry) {
      const aria = ariaById.get(rowId);
      if (aria !== undefined) registration.aria(aria);
    }
  }, [ariaById, rowRegistry]);

  const columnWindowTuple = useMemo(
    () => [columnWindow.firstIndex, columnWindow.lastIndex] as const,
    [columnWindow.firstIndex, columnWindow.lastIndex],
  );
  // What every group row shares; a horizontal scroll never changes it.
  const groupEnv = useMemo(
    () =>
      tree.grouped
        ? createGroupRowEnv({
            api,
            layout,
            locale: env.locale,
            messages: env.messages,
            rowMap,
            renderGroupRow,
          })
        : undefined,
    [tree.grouped, api, layout, env.locale, env.messages, rowMap, renderGroupRow],
  );

  // --- Visible-first fill state ---------------------------------------------------------------
  const scrollX = useScrollXController();
  const [, commitFill] = useReducer((n: number) => n + 1, 0);
  const [seen] = useState(() => new Map<string, SeenRow>());
  const [fillRows] = useState(() => (limit: number, onlyMounted?: boolean) => {
    let left = limit;
    for (const row of seen.values()) {
      if (!row.filled && !(onlyMounted && row.skipped) && (left -= 1) >= 0) row.filled = true;
    }
  });
  const partialRef = useRef(false);
  const coldCommits = useRef(0);
  /** The user is doing something: the fill waits until nothing happened for `FILL_DELAY_MS`. */
  const resting = useRef(false);
  const armFill = useRef<() => void>(undefined);
  const [clock] = useState(() => createFillClock(() => void (resting.current = false)));
  /** On which side of the window rows the retained row stands in the document. */
  const side = useRef<"unshift" | "push">(undefined);
  /** Since when rows wait for the fill at this scroll position. */
  const waiting = useRef<{ readonly top: number; readonly since: number }>(undefined);
  const viewport = api.getSnapshot().viewport;
  const fullFirst = columnWindow.firstIndex;
  const fullLast = columnWindow.lastIndex;
  /** The columns on screen and one on each side; all of the window while the width is not known. */
  const partialRange = (): readonly [number, number] => {
    const { containerWidth, scrollLeft } = api.getSnapshot().viewport;
    if (containerWidth === 0 || fullLast < fullFirst) return [fullFirst, fullLast];
    const prefix = mainPrefixOf(layout);
    const [first, last] = visibleColumnRange(prefix, Math.abs(scrollLeft), containerWidth);
    const from = Math.min(fullLast, Math.max(fullFirst, first - 1));
    return [from, Math.max(from, Math.min(fullLast, last + 1))];
  };
  const [partialFirst, partialLast] = partialRange();
  const partialWindow = useMemo(
    () => [partialFirst, partialLast] as const,
    [partialFirst, partialLast],
  );
  // Before the first rows: what decides if a text fits is read from the probe cells alone, and not from
  // the rows once they are in, which had to be styled for it and written again (PF-MOUNT). React runs
  // this before it commits anything else, and the first commit has told the grid its width.
  const isEmpty = rows.length === 0;
  useEffect(() => {
    if (!isEmpty || api.getSnapshot().viewport.containerWidth === 0) return;
    rowTemplatesOf(ctx, partialRange(), rowHeight);
    if (fit.settle()) ctx.templates.clear();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx, fit, isEmpty, rowHeight]);
  const visibleTop = viewport.scrollTop - rowHeight;
  const visibleBottom = viewport.scrollTop + viewport.containerHeight + rowHeight;
  // The focused row never waits for the fill: leaving it out would drop DOM focus (INV-12). Nor does one
  // that was drawn before it got the focus: a scroll that starts before the fill would take it away.
  const focusedId = api.getSnapshot().focusedCell?.rowId;
  if (focusedId !== undefined) {
    seen.set(focusedId, { cold: false, filled: seen.get(focusedId)?.filled === true });
  }
  let entering = 0;
  /** The window has none of the rows of the last one. */
  let isJump = true;
  for (const row of rows) {
    if (!canRetain(row) || row.rowId === undefined) continue;
    if (seen.has(row.rowId)) isJump = false;
    else entering += 1;
  }
  const cold = entering > COLD_ROWS;
  if (cold) coldCommits.current += 1;
  // After a mount the fill starts with the first paint. Later on, and once the grid is scrolled
  // down, rows that enter are often followed by others: it waits until the window is still.
  if (entering > 0 && (coldCommits.current > 1 || viewport.scrollTop > 0)) {
    resting.current = true;
  }
  const inWindow = new Set<string>();
  /** Something in the document lacks columns: a horizontal scroll must fill it first. */
  let partial = scrollX?.isWide() === false;
  let pending = rows.length > 0 && partial;
  let pendingCold = pending;
  // --------------------------------------------------------------------------------------------

  const isOverscan = (top: number, height: number): boolean =>
    top + height <= visibleTop || top >= visibleBottom;
  /** True when the row mounts the whole column window; "skip" while it waits for the fill. */
  const fillOf = (rowId: string, top: number, height: number): boolean | "skip" => {
    inWindow.add(rowId);
    let entry = seen.get(rowId);
    if (entry === undefined) {
      entry = { cold, filled: false };
      seen.set(rowId, entry);
    }
    if (entry.filled) return true;
    pending = true;
    if (entry.cold) pendingCold = true;
    // A cold commit leaves its entering overscan rows to the fill.
    entry.skipped = entry.cold && isOverscan(top, height);
    if (entry.skipped) return "skip";
    partial = true;
    return false;
  };

  const statusRow = (
    row: Extract<RenderRow<TRow>, { kind: "child" }>,
    index: number,
    top: number,
    height: number,
  ): ReactNode => (
    <ChildStatusRow
      key={row.rowId}
      api={api}
      row={row}
      ariaRowIndex={firstAriaRow + index}
      columnId={allColumns[0]?.id}
      colSpan={allColumns.length}
      style={{ height, top }}
      locale={env.locale}
      messages={env.messages}
      render={renderChildRowsStatus}
    />
  );

  const groupRow = (
    row: Extract<RenderRow<TRow>, { kind: "group" }>,
    index: number,
    top: number,
    height: number,
    next: RenderRow<TRow> | undefined,
  ): ReactNode =>
    groupEnv && (
      <GroupRow
        key={row.rowId}
        env={groupEnv}
        row={row}
        ariaRowIndex={firstAriaRow + index}
        offset={top}
        height={height}
        status={childStatusOf(row, next)}
      />
    );

  const virtualRow = (
    row: Extract<RenderRow<TRow>, { kind: "data" | "child" }>,
    top: number,
    height: number,
    window: readonly [number, number],
  ): ReactNode => (
    <VirtualRow
      key={row.rowId}
      rowId={row.rowId}
      top={top}
      height={height}
      columnLayoutVersion={structure.columnLayoutVersion}
      columnWindow={window}
      tree={row.kind === "child" ? "line" : row.tree}
    />
  );

  // One keyed array for window rows AND the retained row: a focused row crossing the window edge
  // keeps its element, in its place, so DOM focus survives (INV-12).
  const items: ReactNode[] = rows.map((row, index) => {
    const absoluteIndex = firstIndex + index;
    const top = startOffset + (rowMetrics.offsets[index] ?? 0);
    const height = rowMetrics.heights[index] ?? rowHeight;
    if (row.kind === "group") {
      if (groupEnv === undefined) return null;
      inWindow.add(row.rowId);
      const entry = seen.get(row.rowId) ?? { cold, filled: !isOverscan(top, height) };
      seen.set(row.rowId, entry);
      // A group row has no columns to fill: it waits for the fill only as a cold overscan row.
      if (entry.cold && !entry.filled && isOverscan(top, height)) {
        pending = true;
        pendingCold = true;
        return null;
      }
      return groupRow(row, absoluteIndex, top, height, rows[index + 1]);
    }
    if (row.kind === "detail") {
      if (!renderDetail) return null;
      return (
        <DetailRow
          key={row.rowId}
          api={api}
          row={row.row}
          rowId={row.rowId}
          parentRowId={row.parentRowId}
          ariaRowIndex={firstAriaRow + absoluteIndex}
          offset={top}
          height={height}
          minHeight={detailRowMinHeight}
          maxHeight={detailRowMaxHeight}
          ariaLevel={(row.level ?? 1) + 1}
          renderDetail={renderDetail as (context: DetailRendererContext<TRow>) => ReactNode}
          rowMap={rowMap}
        />
      );
    }
    if (row.kind === "child" && row.status !== undefined) {
      return statusRow(row, absoluteIndex, top, height);
    }
    if (row.kind === "placeholder") {
      // Not a loaded row (INV-15): it holds the place, outside the accessibility tree.
      return (
        <div
          key={row.rowId}
          aria-hidden="true"
          className="bmesh-row-positioner"
          data-bmesh-placeholder-row={row.state}
          style={{ height, top }}
        >
          <div className="bmesh-loading-skeleton-row" style={{ blockSize: height }} />
        </div>
      );
    }
    if (row.rowId === undefined) return null;
    const filled = fillOf(row.rowId, top, height);
    if (filled === "skip") return null;
    return virtualRow(row, top, height, filled ? columnWindowTuple : partialWindow);
  });
  for (const rowId of seen.keys()) if (!inWindow.has(rowId)) seen.delete(rowId);
  partialRef.current = partial;

  // The fill: slices in idle time, each a non-urgent commit that arms the next one. Browsers that
  // cannot tell when they are idle fill in one commit, and only after a cold one: a timer could land
  // inside a scroll frame.
  useEffect(() => {
    const { canIdle } = clock;
    if (!pending || (!pendingCold && !canIdle)) {
      clock.stop();
      armFill.current = undefined;
      if (pending) return;
      waiting.current = undefined;
      // An answer without rows has no fill: the header still gets all its columns.
      if (env.noRows) startTransition(() => scrollX?.widen());
      return;
    }
    if (waiting.current?.top !== viewport.scrollTop) {
      waiting.current = { top: viewport.scrollTop, since: performance.now() };
    }
    const { since } = waiting.current;
    const fill = () =>
      startTransition(() => {
        // The header is a slice of its own.
        const headerFirst = scrollX?.isWide() === false;
        if (headerFirst) scrollX.widen();
        if (!headerFirst || !canIdle) fillRows(canIdle ? FILL_SLICE_ROWS : Infinity);
        commitFill();
      });
    armFill.current = () => {
      if (performance.now() - since > FILL_LIMIT_MS) {
        clock.stop();
        fill();
      } else clock.wait(resting.current || !canIdle ? FILL_DELAY_MS : 0, fill);
    };
    armFill.current();
  });
  useEffect(() => {
    // Whatever happens in the grid, a new window included, puts a fill that waits off.
    const putOff = (): void => {
      if (armFill.current === undefined) return;
      resting.current = true;
      armFill.current();
    };
    const offs = [source.subscribeChrome(putOff), source.subscribeStructure(putOff), clock.stop];
    return () => {
      for (const off of offs) off();
    };
  }, [source, clock]);

  // A horizontal scroll fills before the frame paints: no missing column inside the viewport.
  useEffect(() => {
    if (scrollX === null) return;
    return scrollX.subscribe(() => {
      resting.current = true;
      armFill.current?.();
      if (!partialRef.current) return;
      partialRef.current = false;
      queueMicrotask(() =>
        flushSync(() => {
          scrollX.widen();
          fillRows(Infinity, true);
          commitFill();
        }),
      );
    });
  }, [scrollX, fillRows]);
  if (!retained || isJump) side.current = undefined;
  if (retained) {
    const { row, index } = retained;
    const { totalHeight } = rowMetrics;
    const local = index - firstIndex;
    // In the order of the list. Then what two windows share never changes its order, and React moves no
    // element: a move takes the focus away for a moment, which ends a composition and closes a select.
    // A live change can send it to the other side of the same rows: it stays where it is in the document
    // until it comes into the window or the window has other rows. `aria-rowindex` says its place.
    side.current ??= local < 0 ? "unshift" : "push";
    const top = offsetOutside(local, rows.length, startOffset, totalHeight, rowHeight);
    items[side.current](
      row.kind === "group"
        ? groupRow(row, index, top, rowHeight, api._displayRows().rowAt(index + 1))
        : row.kind === "child" && row.status !== undefined
          ? statusRow(row, index, top, rowHeight)
          : virtualRow(row, top, rowHeight, columnWindowTuple),
    );
  }

  return (
    <>
      <BodyContext.Provider value={ctx as BodyContextValue<unknown>}>{items}</BodyContext.Provider>
      <div ref={fitProbeRef} className="bmesh-fit-probe" aria-hidden="true" />
    </>
  );
};

export const BodyRows = /*#__PURE__*/ memo(
  /*#__PURE__*/ Object.assign(BodyRowsImpl, { displayName: "BodyRows" }),
) as typeof BodyRowsImpl;
