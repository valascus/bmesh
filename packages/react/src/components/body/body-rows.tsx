import type { ReactNode } from "react";
import {
  memo,
  startTransition,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { flushSync } from "react-dom";
import {
  computeRenderRowMetrics,
  type GridSnapshot,
  type GroupTreeNodeStatus,
  type RenderRow,
} from "@bmesh/core";
import { computeAriaRowIndex, resolveGridRole } from "../../aria/aria-attrs";
import { useCustomRenderers, useGridApiContext } from "../../hooks/use-grid-api-context";
import { shallowEqual, useGridSelector, useSnapshotSelector } from "../../hooks/use-grid-selector";
import type { GridInteractionHandlers } from "../../interactions/use-grid-interactions";
import { useRowElementMap } from "../../intent/row-element-map";
import { createCellFit, FIT_SAMPLE } from "../../rendering/cell-fit";
import type { RowAria } from "../../rendering/row-composer";
import { gridSourceOf, type GridSelectorState, type StructureView } from "../../store/grid-source";
import type { BMeshSlots, DetailRendererContext } from "../../types/bmesh-props";
import { DetailRow } from "../detail-row";
import { ChildStatusRow } from "./child-rows";
import { columnTypeOf } from "./custom-cell";
import { createGroupRowEnv, GroupRow } from "../group-row";
import {
  mainPrefixOf,
  useHorizontalColumnWindow,
  useScrollXController,
  visibleColumnRange,
} from "../horizontal-window";
import { useRetainedRow } from "./retained-rows";
import {
  BodyContext,
  VirtualRow,
  type BodyContextValue,
  type BodyLayoutColumns,
  type RowRegistration,
} from "./virtual-row";

export interface BodyRowsProps<TRow = unknown> {
  interactions: GridInteractionHandlers;
  prefetchColumns?: number | undefined;
  renderDetail?: ((context: DetailRendererContext<TRow>) => ReactNode) | undefined;
  detailRowEstimatedHeight?: number | undefined;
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

const DEFAULT_DETAIL_ROW_ESTIMATED_HEIGHT = 96;

/**
 * Visible-first commits (phase v2-02 §4.2, PF-MOUNT / PF-SCROLL). A row that enters the window
 * mounts only the columns the viewport shows (plus one each side); the rest of the column window
 * fills in ONE non-urgent commit once the window has been still for `FILL_DELAY_MS`. A "cold"
 * commit (mount, a query change, a jump: more than `COLD_ROWS` rows enter at once; a 1-row or 10-row scroll is never cold) also leaves out
 * the entering overscan rows until that fill. A horizontal scroll with unfilled rows fills them
 * synchronously, before the frame paints, so h-scroll never meets a missing column.
 */
const FILL_DELAY_MS = 120;
const COLD_ROWS = 24;

interface SeenRow {
  /** The fill epoch the row entered in: the row is filled once the epoch moves past it. */
  readonly epoch: number;
  /** Entered in a cold commit: left out while outside the visible rows and unfilled. */
  readonly cold: boolean;
}

/** Everything the body reads besides the structure; none of it moves on scroll. */
const selectBodyEnv = <TRow,>(snapshot: GridSnapshot<TRow>) => ({
  renderRowMetrics: snapshot.renderRowMetrics,
  rowHeight: snapshot.viewport.rowHeight,
  pinnedTopCount: snapshot.pinnedTop.length,
  rowFormat: snapshot.rowFormat,
  locale: snapshot.locale,
  messages: snapshot.messages,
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
  detailRowEstimatedHeight = DEFAULT_DETAIL_ROW_ESTIMATED_HEIGHT,
  detailRowMinHeight,
  detailRowMaxHeight,
  actionsDisplayMax,
  requestConfirm,
  renderGroupRow,
  renderChildRowsStatus,
}: BodyRowsProps<TRow>) => {
  // Reads the live viewport during render (visible-first slices); must not be memoised.
  "use no memo";
  const api = useGridApiContext<TRow>();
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
  const { rows, firstIndex, startOffset } = structure;
  const { rowHeight, pinnedTopCount } = env;
  const childRows = api._childRowCount?.() !== undefined;
  const isTreegrid =
    childRows ||
    resolveGridRole({ hasDetailRows: renderDetail !== undefined, grouped: tree.grouped }) ===
      "treegrid";
  const allColumns = [...layout.visibleStart, ...layout.visibleMain, ...layout.visibleEnd];
  const treeColumnId = childRows
    ? allColumns.find((column) => {
        const type = columnTypeOf(column);
        return type !== "selection" && type !== "actions";
      })?.id
    : undefined;

  const rowMetrics = useMemo(
    () =>
      env.renderRowMetrics ??
      computeRenderRowMetrics(rows, (row: RenderRow<TRow>) =>
        row.kind === "detail" ? detailRowEstimatedHeight : rowHeight,
      ),
    [detailRowEstimatedHeight, rows, env.renderRowMetrics, rowHeight],
  );

  const expandedDetailParents = useMemo(() => {
    const parents = new Set(tree.expandedDetail);
    for (const row of rows) if (row.kind === "detail") parents.add(row.parentRowId);
    return parents;
  }, [tree.expandedDetail, rows]);

  /** Structural aria per row id for the current structure (composer input). */
  const ariaById = useMemo(() => {
    const map = new Map<string, RowAria>();
    rows.forEach((row, index) => {
      if (row.kind !== "data" && (row.kind !== "child" || row.row === undefined)) return;
      if (row.rowId === undefined) return;
      const absoluteIndex = firstIndex + index;
      map.set(row.rowId, {
        rowIndex: computeAriaRowIndex(absoluteIndex, pinnedTopCount),
        displayIndex: absoluteIndex,
        level: isTreegrid ? (row.level ?? 0) + 1 : undefined,
        posInSet: isTreegrid ? row.posInSet : undefined,
        setSize: isTreegrid ? row.setSize : undefined,
        expanded:
          row.kind === "data" && row.tree !== undefined
            ? row.tree.expanded
            : row.kind === "data" && renderDetail !== undefined
              ? expandedDetailParents.has(row.rowId)
              : undefined,
      });
    });
    return map;
  }, [rows, firstIndex, pinnedTopCount, isTreegrid, renderDetail, expandedDetailParents]);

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
      fit,
      treeColumnId,
    ],
  );

  useEffect(() => {
    const probe = fitProbeRef.current;
    return probe === null ? undefined : fit.observe(probe);
  }, [fit]);
  // Runs after the rows' effects: cells of columns this commit mounted for the first time.
  useLayoutEffect(() => fit.settle());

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

  const retained = useRetainedRow(api, structure.windowRowIds, rowRegistry, pinnedTopCount);

  // --- Visible-first fill state ---------------------------------------------------------------
  const scrollX = useScrollXController();
  const [fillEpoch, setFillEpoch] = useState(1);
  const [seen] = useState(() => new Map<string, SeenRow>());
  const pendingRef = useRef(false);
  const fillToken = useRef(0);
  const viewport = api.getSnapshot().viewport;
  const fullFirst = columnWindow.firstIndex;
  const fullLast = columnWindow.lastIndex;
  let partialFirst = fullFirst;
  let partialLast = fullLast;
  if (viewport.containerWidth > 0 && fullLast >= fullFirst) {
    const [first, last] = visibleColumnRange(
      mainPrefixOf(layout),
      Math.abs(viewport.scrollLeft),
      viewport.containerWidth,
    );
    partialFirst = Math.min(fullLast, Math.max(fullFirst, first - 1));
    partialLast = Math.max(partialFirst, Math.min(fullLast, last + 1));
  }
  const partialWindow = useMemo(
    () => [partialFirst, partialLast] as const,
    [partialFirst, partialLast],
  );
  const visibleTop = viewport.scrollTop - rowHeight;
  const visibleBottom = viewport.scrollTop + viewport.containerHeight + rowHeight;
  let entering = 0;
  for (const row of rows) {
    if (
      (row.kind === "data" || row.kind === "group" || row.kind === "child") &&
      row.rowId !== undefined &&
      !seen.has(row.rowId)
    )
      entering += 1;
  }
  const cold = entering > COLD_ROWS;
  // A fill still rendering in the background is for rows this commit replaces: drop it, so it does
  // not compete with this commit's frame. The effect below arms a new one.
  if (cold) fillToken.current += 1;
  const inWindow = new Set<string>();
  let pending = false;
  let pendingCold = false;
  // --------------------------------------------------------------------------------------------

  const isOverscan = (top: number, height: number): boolean =>
    top + height <= visibleTop || top >= visibleBottom;
  /** True when the row mounts the whole column window; "skip" while it waits for the fill. */
  const fillOf = (rowId: string, top: number, height: number): boolean | "skip" => {
    inWindow.add(rowId);
    let entry = seen.get(rowId);
    if (entry === undefined) {
      entry = { epoch: fillEpoch, cold };
      seen.set(rowId, entry);
    }
    if (entry.epoch < fillEpoch) return true;
    pending = true;
    if (entry.cold) pendingCold = true;
    // A cold commit leaves its entering overscan rows to the fill.
    return entry.cold && isOverscan(top, height) ? "skip" : false;
  };

  // One keyed array for window rows AND the retained row: a focused row crossing the window edge
  // keeps its element (React moves it by key), so DOM focus survives (INV-12).
  const items: ReactNode[] = rows.map((row, index) => {
    const absoluteIndex = firstIndex + index;
    const top = startOffset + (rowMetrics.offsets[index] ?? 0);
    const height = rowMetrics.heights[index] ?? rowHeight;
    if (row.kind === "group") {
      if (groupEnv === undefined) return null;
      inWindow.add(row.rowId);
      const entry = seen.get(row.rowId) ?? { epoch: fillEpoch, cold };
      seen.set(row.rowId, entry);
      // A group row has no columns to fill: it waits for the fill only as a cold overscan row.
      if (entry.cold && entry.epoch === fillEpoch && isOverscan(top, height)) {
        pending = true;
        pendingCold = true;
        return null;
      }
      return (
        <GroupRow
          key={row.rowId}
          env={groupEnv}
          row={row}
          ariaRowIndex={computeAriaRowIndex(absoluteIndex, pinnedTopCount)}
          offset={top}
          height={height}
          status={childStatusOf(row, rows[index + 1])}
        />
      );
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
          ariaRowIndex={computeAriaRowIndex(absoluteIndex, pinnedTopCount)}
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
      return (
        <ChildStatusRow
          key={row.rowId}
          api={api}
          rowId={row.rowId}
          parentId={row.parentRowId}
          status={row.status}
          level={row.level}
          ariaRowIndex={computeAriaRowIndex(absoluteIndex, pinnedTopCount)}
          columnId={allColumns[0]?.id}
          colSpan={allColumns.length}
          style={{ height, transform: `translateY(${top}px)` }}
          locale={env.locale}
          messages={env.messages}
          render={renderChildRowsStatus}
        />
      );
    }
    if (row.kind === "placeholder") {
      // Not a loaded row (INV-15): it holds the place, outside the accessibility tree.
      return (
        <div
          key={row.rowId}
          aria-hidden="true"
          className="bmesh-row-positioner"
          data-bmesh-placeholder-row={row.state}
          style={{ height, transform: `translateY(${top}px)` }}
        >
          <div className="bmesh-loading-skeleton-row" style={{ blockSize: height }} />
        </div>
      );
    }
    if (row.rowId === undefined) return null;
    const filled = fillOf(row.rowId, top, height);
    if (filled === "skip") return null;
    return (
      <VirtualRow
        key={row.rowId}
        rowId={row.rowId}
        top={top}
        height={height}
        columnLayoutVersion={structure.columnLayoutVersion}
        columnWindow={filled ? columnWindowTuple : partialWindow}
        tree={row.kind === "child" ? "line" : row.tree}
      />
    );
  });
  for (const rowId of seen.keys()) if (!inWindow.has(rowId)) seen.delete(rowId);
  pendingRef.current = pending;

  // The fill: one non-urgent commit, re-armed by every commit. After a cold commit it runs once
  // the window has been still for FILL_DELAY_MS; rows that entered one by one during a scroll fill
  // when the browser is idle (never inside a scroll frame), or on the first horizontal scroll.
  useEffect(() => {
    if (!pending) return;
    const token = fillToken.current;
    const fill = () =>
      startTransition(() =>
        setFillEpoch((epoch) => (fillToken.current === token ? epoch + 1 : epoch)),
      );
    if (pendingCold) {
      const timer = setTimeout(fill, FILL_DELAY_MS);
      return () => clearTimeout(timer);
    }
    if (typeof requestIdleCallback !== "function") return;
    const handle = requestIdleCallback(fill);
    return () => cancelIdleCallback(handle);
  });

  // A horizontal scroll fills before the frame paints: no missing column inside the viewport.
  useEffect(() => {
    if (scrollX === null) return;
    return scrollX.subscribe(() => {
      if (!pendingRef.current) return;
      pendingRef.current = false;
      queueMicrotask(() => flushSync(() => setFillEpoch((epoch) => epoch + 1)));
    });
  }, [scrollX]);
  if (retained !== undefined) {
    items.push(
      <VirtualRow
        key={retained.rowId}
        rowId={retained.rowId}
        top={retained.index * rowHeight}
        height={rowHeight}
        columnLayoutVersion={structure.columnLayoutVersion}
        columnWindow={columnWindowTuple}
      />,
    );
  }

  return (
    <>
      <BodyContext.Provider value={ctx as BodyContextValue<unknown>}>{items}</BodyContext.Provider>
      <div className="bmesh-fit-probe" aria-hidden="true">
        <div ref={fitProbeRef} className="bmesh-cell" data-bmesh-fit-sample={FIT_SAMPLE} />
      </div>
    </>
  );
};

export const BodyRows = /*#__PURE__*/ memo(
  /*#__PURE__*/ Object.assign(BodyRowsImpl, { displayName: "BodyRows" }),
) as typeof BodyRowsImpl;
