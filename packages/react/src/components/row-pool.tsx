import type { MouseEvent, PointerEvent, ReactNode } from "react";
import { memo, useCallback, useLayoutEffect, useMemo, useRef } from "react";
import {
  computeRenderRowMetrics,
  type GridApi,
  type GridSnapshot,
  type NormalizedColumn,
  type RenderRow,
  type RenderRowMetrics,
  type RowFormatConfig,
} from "@bmesh/core";
import { computeAriaColIndex, computeAriaRowIndex, resolveGridRole } from "../aria/aria-attrs";
import { handleCellContextMenu, handleRowContextMenu } from "../interactions/context-menu-events";
import { useGridApiContext } from "../hooks/use-grid-api-context";
import { shallowEqual, useGridSelector } from "../hooks/use-grid-selector";
import type { GridInteractionHandlers } from "../interactions/use-grid-interactions";
import { useRowElementMap } from "../intent/row-element-map";
import type { RowElementMap } from "../intent/row-element-map";
import { useRowFormatComposer } from "../rendering/use-format-composer";
import {
  isColumnInRange,
  useRowInteractionState,
  type RowInteractionState,
} from "../rendering/row-interaction-state";
import { Cell } from "./cell";
import { useHorizontalColumnWindow, useScrollXStrip } from "./horizontal-window";
import { DetailRow } from "./detail-row";
import { GroupRow, type GroupRowProps } from "./group-row";
import { PinnedColumnPane } from "./pinned-column-pane";
import type { BMeshSlots, DetailRendererContext } from "../types/bmesh-props";

export interface RowPoolProps<TRow = unknown> {
  interactions: GridInteractionHandlers;
  prefetchColumns?: number | undefined;
  renderDetail?: ((context: DetailRendererContext<TRow>) => ReactNode) | undefined;
  detailRowEstimatedHeight?: number | undefined;
  detailRowMinHeight?: number | undefined;
  detailRowMaxHeight?: number | undefined;
  actionsDisplayMax?: number | undefined;
  requestConfirm?: BMeshSlots<TRow>["requestConfirm"] | undefined;
}

interface RowColumns<TRow> {
  start: readonly NormalizedColumn<TRow>[];
  main: readonly NormalizedColumn<TRow>[];
  end: readonly NormalizedColumn<TRow>[];
  totalMainCount: number;
}

/**
 * Every prop is a primitive or an object whose identity only changes when its content does, so a
 * row that stays in the window skips rendering entirely when the window moves (D-5 / INV-9).
 * Selection, focus and range state arrive through the row's own store subscription.
 */
interface VirtualRowProps<TRow> {
  api: GridApi<TRow>;
  row: TRow;
  rowId: string;
  absoluteIndex: number;
  pinnedTopCount: number;
  rowOffset: number;
  rowHeight: number;
  columns: RowColumns<TRow>;
  widths: Readonly<Record<string, number>>;
  horizontalOffsets: Readonly<Record<string, number>>;
  horizontalTotalWidth: number;
  mainFirstIndex: number;
  rowMap: RowElementMap;
  interactions: GridInteractionHandlers;
  highlights: ReadonlyMap<string, ReadonlySet<string>>;
  rowFormat: RowFormatConfig<TRow> | undefined;
  detailExpanded?: boolean | undefined;
  hasDetailRenderer: boolean;
  ariaLevel?: number | undefined;
  ariaPosInSet?: number | undefined;
  ariaSetSize?: number | undefined;
  actionsDisplayMax?: number | undefined;
  requestConfirm?: BMeshSlots<TRow>["requestConfirm"] | undefined;
}

const CELL_SELECTOR = "[data-bmesh-column-id]";

/**
 * Resolve the cell of THIS row whose DOM contains the event target: the nearest
 * `[data-bmesh-column-id]` ancestor whose owning `[data-bmesh-row-id]` is the handling row (skips
 * cells of a grid nested inside a cell). Undefined for the row's own area and for portal targets
 * outside the row's DOM (those are handled by the cell, see cell.tsx).
 */
const cellElementOf = (event: {
  target: EventTarget;
  currentTarget: Element;
}): { element: Element; columnId: string } | undefined => {
  const row = event.currentTarget;
  let element = event.target instanceof Element ? event.target.closest(CELL_SELECTOR) : null;
  while (element !== null) {
    if (element.closest("[data-bmesh-row-id]") === row) {
      const columnId = element.getAttribute("data-bmesh-column-id");
      return columnId === null ? undefined : { element, columnId };
    }
    element = element.parentElement?.closest(CELL_SELECTOR) ?? null;
  }
  return undefined;
};

const renderCells = <TRow,>(
  props: VirtualRowProps<TRow>,
  state: RowInteractionState,
  pane: "start" | "main" | "end",
  paneColumns: readonly NormalizedColumn<TRow>[],
): ReactNode[] => {
  const { api, row, rowId, columns, interactions, actionsDisplayMax, requestConfirm } = props;
  const startCount = columns.start.length;
  return paneColumns.map((column, index) => {
    const visibleIndex =
      pane === "start"
        ? index
        : pane === "main"
          ? startCount + props.mainFirstIndex + index
          : startCount + columns.totalMainCount + index;
    const ariaColIndex = computeAriaColIndex({
      pane,
      index,
      ...(pane === "main" ? { mainFirstIndex: props.mainFirstIndex } : {}),
      visibleStartCount: startCount,
      visibleMainCount: columns.totalMainCount,
    });
    const cell = (
      <Cell
        key={pane === "main" ? undefined : column.id}
        api={api}
        rowId={rowId}
        row={row}
        column={column}
        ariaColIndex={ariaColIndex}
        isFocused={state.focusedColumnId === column.id}
        isRowSelected={state.selected}
        isInRangeSelection={state.rangeSpans.length > 0 && isColumnInRange(state, visibleIndex)}
        interactions={interactions}
        actionsDisplayMax={actionsDisplayMax}
        requestConfirm={requestConfirm}
      />
    );
    if (pane !== "main") return cell;
    return (
      <div
        key={column.id}
        className="bmesh-cell-positioner"
        style={{
          position: "absolute",
          insetInlineStart: props.horizontalOffsets[column.id] ?? 0,
          width: props.widths[column.id],
        }}
      >
        {cell}
      </div>
    );
  });
};

const VirtualRowImpl = <TRow,>(props: VirtualRowProps<TRow>) => {
  const {
    api,
    rowId,
    absoluteIndex,
    pinnedTopCount,
    rowOffset,
    rowHeight,
    columns,
    horizontalTotalWidth,
    rowMap,
    interactions,
    highlights,
    rowFormat,
    detailExpanded,
    hasDetailRenderer,
    ariaLevel,
    ariaPosInSet,
    ariaSetSize,
  } = props;
  const ref = useRef<HTMLDivElement>(null);
  const state = useRowInteractionState(api, rowId);
  const scrollXStrip = useScrollXStrip();

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    rowMap.set(rowId, element);
    return () => {
      if (rowMap.get(rowId) === element) rowMap.delete(rowId);
    };
  }, [rowMap, rowId]);

  // Locale and messages are updated in place by setLocale/setMessages (ADR-0012) and fanned out
  // through the row channel, so they are read at render time rather than subscribed.
  const env = api.getSnapshot();
  const rowFormatRef = useRowFormatComposer<TRow>({
    api,
    rowId,
    locale: env.locale,
    messages: env.messages,
    highlights,
    rowFormat,
    row: props.row,
  });
  // Stable merged ref: feeds both the rowMap element ref and the (stable) format composer.
  const setBoxRef = useCallback(
    (element: HTMLDivElement | null) => {
      ref.current = element;
      rowFormatRef(element);
    },
    [rowFormatRef],
  );
  const onClick = useCallback(
    (event: Parameters<GridInteractionHandlers["onRowClick"]>[1]) =>
      interactions.onRowClick(rowId, event),
    [interactions, rowId],
  );
  // Cell pointer and context-menu handling is delegated here (one set of handlers per row instead
  // of five closures per cell). React handlers, so bubbling through portals is unchanged; cells
  // that can host portals handle their portal events themselves (cell.tsx).
  const onPointerDown = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      const cell = cellElementOf(event);
      if (cell) interactions.onCellPointerDown({ rowId, columnId: cell.columnId }, event);
    },
    [interactions, rowId],
  );
  const onPointerMove = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      const cell = cellElementOf(event);
      if (cell) interactions.onCellPointerMove({ rowId, columnId: cell.columnId }, event);
    },
    [interactions, rowId],
  );
  const onPointerUp = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      const cell = cellElementOf(event);
      if (cell) interactions.onCellPointerUp({ rowId, columnId: cell.columnId }, event);
    },
    [interactions, rowId],
  );
  const onPointerCancel = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (cellElementOf(event)) interactions.onCellPointerCancel();
    },
    [interactions],
  );
  const onContextMenu = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      const cell = cellElementOf(event);
      // A cell target emits a cell event only (handleCellContextMenu stops propagation); the
      // row's own area emits a row event.
      if (cell) handleCellContextMenu(api, rowId, cell.columnId, event, cell.element);
      else handleRowContextMenu(api, rowId, event);
    },
    [api, rowId],
  );
  const onFocus = useCallback(() => {
    api._notifyRowFocus(rowId, "mouse");
  }, [api, rowId]);

  const isSelected = state.selected;
  return (
    <div
      className="bmesh-row-positioner"
      style={{
        position: "absolute",
        insetInlineStart: 0,
        insetBlockStart: 0,
        height: rowHeight,
        width: "100%",
        transform: `translateY(${rowOffset}px)`,
      }}
    >
      <div
        ref={setBoxRef}
        role="row"
        aria-rowindex={computeAriaRowIndex(absoluteIndex, pinnedTopCount)}
        aria-selected={isSelected ? true : undefined}
        aria-expanded={hasDetailRenderer ? Boolean(detailExpanded) : undefined}
        aria-level={ariaLevel}
        aria-posinset={ariaPosInSet}
        aria-setsize={ariaSetSize}
        tabIndex={-1}
        data-bmesh-row-id={rowId}
        data-bmesh-row-parity={absoluteIndex % 2 === 0 ? "even" : "odd"}
        className={isSelected ? "bmesh-row bmesh-row-selected" : "bmesh-row"}
        onClick={onClick}
        onContextMenu={onContextMenu}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onFocus={onFocus}
      >
        <PinnedColumnPane side="start">
          {renderCells(props, state, "start", columns.start)}
        </PinnedColumnPane>
        <div className="bmesh-row-main">
          <div
            ref={scrollXStrip}
            className="bmesh-row-inner"
            style={{ width: horizontalTotalWidth }}
          >
            {renderCells(props, state, "main", columns.main)}
          </div>
        </div>
        <PinnedColumnPane side="end">
          {renderCells(props, state, "end", columns.end)}
        </PinnedColumnPane>
      </div>
    </div>
  );
};

(VirtualRowImpl as { displayName?: string }).displayName = "VirtualRow";
const VirtualRow = memo(VirtualRowImpl) as typeof VirtualRowImpl;

type GroupRowItemProps<TRow> = Omit<GroupRowProps<TRow>, "onToggle"> & { api: GridApi<TRow> };

const GroupRowItemImpl = <TRow,>({ api, ...props }: GroupRowItemProps<TRow>) => {
  const rowId = props.rowId;
  const onToggle = useCallback(() => {
    api.toggleGroup(rowId);
  }, [api, rowId]);
  return <GroupRow {...props} onToggle={onToggle} />;
};

(GroupRowItemImpl as { displayName?: string }).displayName = "GroupRowItem";
const GroupRowItem = memo(GroupRowItemImpl) as typeof GroupRowItemImpl;

const DEFAULT_DETAIL_ROW_ESTIMATED_HEIGHT = 96;

interface RowWindowSlice<TRow> {
  rows: readonly RenderRow<TRow>[];
  rowsStartIndex: number;
  rowsStartOffset: number | undefined;
  renderRowMetrics: RenderRowMetrics | undefined;
  rowHeight: number;
  pinnedTopCount: number;
  highlights: ReadonlyMap<string, ReadonlySet<string>>;
  rowFormat: RowFormatConfig<TRow> | undefined;
}

const selectRowWindow = <TRow,>(snapshot: GridSnapshot<TRow>): RowWindowSlice<TRow> => ({
  rows: snapshot.rows,
  rowsStartIndex: snapshot.rowsStartIndex,
  rowsStartOffset: snapshot.rowsStartOffset,
  renderRowMetrics: snapshot.renderRowMetrics,
  rowHeight: snapshot.viewport.rowHeight,
  pinnedTopCount: snapshot.pinnedTop.length,
  highlights: snapshot.highlights,
  rowFormat: snapshot.rowFormat,
});

const RowPoolImpl = <TRow,>({
  interactions,
  prefetchColumns = 3,
  renderDetail,
  detailRowEstimatedHeight = DEFAULT_DETAIL_ROW_ESTIMATED_HEIGHT,
  detailRowMinHeight,
  detailRowMaxHeight,
  actionsDisplayMax,
  requestConfirm,
}: RowPoolProps<TRow>) => {
  const api = useGridApiContext<TRow>();
  const rowMap = useRowElementMap();
  const slice = useGridSelector(api, selectRowWindow<TRow>, shallowEqual);
  const { rows, rowsStartIndex, rowHeight, pinnedTopCount, highlights, rowFormat } = slice;
  const {
    layout: columnLayout,
    window: horizontalWindow,
    mainColumns,
  } = useHorizontalColumnWindow(api, prefetchColumns);
  const gridState = api.getState();
  const expandedDetail = gridState.expandedDetail;
  // Same stable derivation as GridView's root role: emit treegrid row hierarchy attributes
  // (aria-level/posinset/setsize) only when the grid is a treegrid.
  const isTreegrid =
    resolveGridRole({
      hasDetailRows: renderDetail !== undefined,
      grouped: (gridState.groupBy?.length ?? 0) > 0,
    }) === "treegrid";
  const rowsStartOffset = slice.rowsStartOffset ?? rowsStartIndex * rowHeight;
  const rowMetrics = useMemo(
    () =>
      slice.renderRowMetrics ??
      computeRenderRowMetrics(rows, (row: RenderRow<TRow>) =>
        row.kind === "detail" ? detailRowEstimatedHeight : rowHeight,
      ),
    [detailRowEstimatedHeight, rows, slice.renderRowMetrics, rowHeight],
  );
  const expandedDetailParents = useMemo(() => {
    const parentRowIds = new Set(expandedDetail);
    for (const row of rows) {
      if (row.kind === "detail") parentRowIds.add(row.parentRowId);
    }
    return parentRowIds;
  }, [expandedDetail, rows]);
  const columns = useMemo<RowColumns<TRow>>(
    () => ({
      start: columnLayout.visibleStart,
      main: mainColumns,
      end: columnLayout.visibleEnd,
      totalMainCount: columnLayout.visibleMain.length,
    }),
    [columnLayout, mainColumns],
  );

  return (
    <>
      {rows.map((row, index) => {
        const absoluteIndex = rowsStartIndex + index;
        const rowOffset = rowsStartOffset + (rowMetrics.offsets[index] ?? 0);
        const height = rowMetrics.heights[index] ?? rowHeight;
        if (row.kind === "group") {
          return (
            <GroupRowItem
              key={row.rowId}
              api={api}
              rowId={row.rowId}
              level={row.group.level}
              expanded={row.expanded}
              label={String(row.group.key)}
              rowCount={row.group.rowCount}
              aggregations={row.group.aggregations}
              ariaRowIndex={computeAriaRowIndex(absoluteIndex, pinnedTopCount)}
              offset={rowOffset}
              height={height}
              columns={columns}
              widths={columnLayout.widths}
              horizontalOffsets={horizontalWindow.offsets}
              horizontalTotalWidth={horizontalWindow.totalWidth}
              mainFirstIndex={horizontalWindow.firstIndex}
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
              offset={rowOffset}
              height={height}
              minHeight={detailRowMinHeight}
              maxHeight={detailRowMaxHeight}
              ariaLevel={(row.level ?? 1) + 1}
              renderDetail={renderDetail as (context: DetailRendererContext<TRow>) => ReactNode}
              rowMap={rowMap}
            />
          );
        }
        const rowId = row.rowId;
        if (rowId === undefined) return null;
        return (
          <VirtualRow
            // Keyed by row id: a row that stays in the window keeps its DOM and skips rendering
            // (memo); only rows entering the window mount (D-5, INV-9).
            key={rowId}
            api={api}
            row={row.row}
            rowId={rowId}
            absoluteIndex={absoluteIndex}
            pinnedTopCount={pinnedTopCount}
            rowOffset={rowOffset}
            rowHeight={height}
            columns={columns}
            widths={columnLayout.widths}
            horizontalOffsets={horizontalWindow.offsets}
            horizontalTotalWidth={horizontalWindow.totalWidth}
            mainFirstIndex={horizontalWindow.firstIndex}
            rowMap={rowMap}
            interactions={interactions}
            highlights={highlights}
            rowFormat={rowFormat}
            detailExpanded={expandedDetailParents.has(rowId)}
            hasDetailRenderer={renderDetail !== undefined}
            ariaLevel={isTreegrid ? (row.level ?? 0) + 1 : undefined}
            ariaPosInSet={isTreegrid ? row.posInSet : undefined}
            ariaSetSize={isTreegrid ? row.setSize : undefined}
            actionsDisplayMax={actionsDisplayMax}
            requestConfirm={requestConfirm}
          />
        );
      })}
    </>
  );
};

/** Memoised: the Viewport re-renders on scroll offsets; the pool re-renders only on its own slices. */
(RowPoolImpl as { displayName?: string }).displayName = "RowPool";
export const RowPool = memo(RowPoolImpl) as typeof RowPoolImpl;
