import type { ReactNode } from "react";
import { useCallback, useLayoutEffect, useMemo, useRef } from "react";
import {
  computeRenderRowMetrics,
  isRowSelected,
  type GridApi,
  type GridSnapshot,
  type NormalizedColumn,
  type RangeSelection,
  type RenderRow,
} from "@hbfs-grid/core";
import { computeAriaColIndex, computeAriaRowIndex, resolveGridRole } from "../aria/aria-attrs";
import { handleRowContextMenu } from "../interactions/context-menu-events";
import { useGridApiContext } from "../hooks/use-grid-api-context";
import { useGridSnapshot } from "../hooks/use-grid-snapshot";
import {
  createRangeMembershipPredicate,
  type RangeMembershipPredicate,
} from "../interactions/selection-reducer";
import type { GridInteractionHandlers } from "../interactions/use-grid-interactions";
import { useRowElementMap } from "../intent/row-element-map";
import type { RowElementMap } from "../intent/row-element-map";
import { useRowFormatComposer } from "../rendering/use-format-composer";
import { Cell } from "./cell";
import { computeHorizontalWindow } from "./horizontal-window";
import { DetailRow } from "./detail-row";
import { GroupRow } from "./group-row";
import { PinnedColumnPane } from "./pinned-column-pane";
import type { HBFSGridSlots, DetailRendererContext } from "../types/hbfs-grid-props";

export interface RowPoolProps<TRow = unknown> {
  interactions: GridInteractionHandlers;
  prefetchColumns?: number | undefined;
  renderDetail?: ((context: DetailRendererContext<TRow>) => ReactNode) | undefined;
  detailRowEstimatedHeight?: number | undefined;
  detailRowMinHeight?: number | undefined;
  detailRowMaxHeight?: number | undefined;
  actionsDisplayMax?: number | undefined;
  requestConfirm?: HBFSGridSlots<TRow>["requestConfirm"] | undefined;
}

interface VirtualRowProps<TRow> {
  api: GridApi<TRow>;
  row: TRow;
  rowId: string;
  snapshot: GridSnapshot<TRow>;
  absoluteIndex: number;
  rowOffset: number;
  rowHeight: number;
  columns: {
    start: readonly NormalizedColumn<TRow>[];
    main: readonly NormalizedColumn<TRow>[];
    end: readonly NormalizedColumn<TRow>[];
    totalMainCount: number;
  };
  widths: Readonly<Record<string, number>>;
  horizontalOffsets: Readonly<Record<string, number>>;
  horizontalTotalWidth: number;
  scrollLeft: number;
  mainFirstIndex: number;
  rowMap: RowElementMap;
  interactions: GridInteractionHandlers;
  rangeMembershipPredicates: readonly RangeMembershipPredicate[];
  detailExpanded?: boolean | undefined;
  hasDetailRenderer: boolean;
  ariaLevel?: number | undefined;
  ariaPosInSet?: number | undefined;
  ariaSetSize?: number | undefined;
  actionsDisplayMax?: number | undefined;
  requestConfirm?: HBFSGridSlots<TRow>["requestConfirm"] | undefined;
}

const VirtualRow = <TRow,>({
  api,
  row,
  rowId,
  snapshot,
  absoluteIndex,
  rowOffset,
  rowHeight,
  columns,
  widths,
  horizontalOffsets,
  horizontalTotalWidth,
  scrollLeft,
  mainFirstIndex,
  rowMap,
  interactions,
  rangeMembershipPredicates,
  detailExpanded,
  hasDetailRenderer,
  ariaLevel,
  ariaPosInSet,
  ariaSetSize,
  actionsDisplayMax,
  requestConfirm,
}: VirtualRowProps<TRow>) => {
  const ref = useRef<HTMLDivElement>(null);
  const isSelected = isRowSelected(snapshot.selection, rowId);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    rowMap.set(rowId, element);
    return () => {
      if (rowMap.get(rowId) === element) rowMap.delete(rowId);
    };
  }, [rowMap, rowId]);

  const notifyFocus = () => {
    api._notifyRowFocus(rowId, "mouse");
  };

  const rowFormatRef = useRowFormatComposer<TRow>({
    api,
    rowId,
    locale: snapshot.locale,
    messages: snapshot.messages,
    highlights: snapshot.highlights,
    rowFormat: snapshot.rowFormat,
  });
  // Stable merged ref: feeds both the rowMap element ref and the (stable) format composer.
  // Re-derivation on snapshot/highlight/rowId change is owned by the composer hook's effects.
  const setBoxRef = useCallback(
    (element: HTMLDivElement | null) => {
      ref.current = element;
      rowFormatRef(element);
    },
    [rowFormatRef],
  );

  return (
    <div
      className="hbfs-grid-row-positioner"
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
        aria-rowindex={computeAriaRowIndex(absoluteIndex, snapshot.pinnedTop.length)}
        aria-selected={isSelected ? true : undefined}
        aria-expanded={hasDetailRenderer ? Boolean(detailExpanded) : undefined}
        aria-level={ariaLevel}
        aria-posinset={ariaPosInSet}
        aria-setsize={ariaSetSize}
        tabIndex={-1}
        data-hbfs-grid-row-id={rowId}
        data-hbfs-grid-row-parity={absoluteIndex % 2 === 0 ? "even" : "odd"}
        className={isSelected ? "hbfs-grid-row hbfs-grid-row-selected" : "hbfs-grid-row"}
        onClick={(event) => interactions.onRowClick(rowId, event)}
        onContextMenu={(event) => handleRowContextMenu(api, rowId, event)}
        onFocus={notifyFocus}
      >
        <PinnedColumnPane side="start">
          {columns.start.map((column, index) => (
            <Cell
              key={column.id}
              api={api}
              rowId={rowId}
              row={row}
              column={column}
              snapshot={snapshot}
              ariaColIndex={computeAriaColIndex({
                pane: "start",
                index,
                visibleStartCount: columns.start.length,
                visibleMainCount: columns.totalMainCount,
              })}
              interactions={interactions}
              rangeMembershipPredicates={rangeMembershipPredicates}
              actionsDisplayMax={actionsDisplayMax}
              requestConfirm={requestConfirm}
            />
          ))}
        </PinnedColumnPane>
        <div className="hbfs-grid-row-main">
          <div
            className="hbfs-grid-row-inner"
            style={{ width: horizontalTotalWidth, transform: `translateX(${-scrollLeft}px)` }}
          >
            {columns.main.map((column, index) => {
              return (
                <div
                  key={column.id}
                  className="hbfs-grid-cell-positioner"
                  style={{
                    position: "absolute",
                    insetInlineStart: horizontalOffsets[column.id] ?? 0,
                    width: widths[column.id],
                  }}
                >
                  <Cell
                    api={api}
                    rowId={rowId}
                    row={row}
                    column={column}
                    snapshot={snapshot}
                    ariaColIndex={computeAriaColIndex({
                      pane: "main",
                      index,
                      mainFirstIndex,
                      visibleStartCount: columns.start.length,
                      visibleMainCount: columns.totalMainCount,
                    })}
                    interactions={interactions}
                    rangeMembershipPredicates={rangeMembershipPredicates}
                    actionsDisplayMax={actionsDisplayMax}
                    requestConfirm={requestConfirm}
                  />
                </div>
              );
            })}
          </div>
        </div>
        <PinnedColumnPane side="end">
          {columns.end.map((column, index) => (
            <Cell
              key={column.id}
              api={api}
              rowId={rowId}
              row={row}
              column={column}
              snapshot={snapshot}
              ariaColIndex={computeAriaColIndex({
                pane: "end",
                index,
                visibleStartCount: columns.start.length,
                visibleMainCount: columns.totalMainCount,
              })}
              interactions={interactions}
              rangeMembershipPredicates={rangeMembershipPredicates}
              actionsDisplayMax={actionsDisplayMax}
              requestConfirm={requestConfirm}
            />
          ))}
        </PinnedColumnPane>
      </div>
    </div>
  );
};

const DEFAULT_DETAIL_ROW_ESTIMATED_HEIGHT = 96;

export const RowPool = <TRow,>({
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
  const snapshot = useGridSnapshot(api);
  const { viewport, rows, rowsStartIndex, rowIdByIndex, columnLayout } = snapshot;
  const gridState = api.getState();
  const expandedDetail = gridState.expandedDetail;
  // Same stable derivation as GridView's root role: emit treegrid row hierarchy attributes
  // (aria-level/posinset/setsize) only when the grid is a treegrid.
  const isTreegrid =
    resolveGridRole({
      hasDetailRows: renderDetail !== undefined,
      grouped: (gridState.groupBy?.length ?? 0) > 0,
    }) === "treegrid";
  const rowsStartOffset = snapshot.rowsStartOffset ?? rowsStartIndex * viewport.rowHeight;
  const rowMetrics = useMemo(
    () =>
      snapshot.renderRowMetrics ??
      computeRenderRowMetrics(rows, (row: RenderRow<TRow>) =>
        row.kind === "detail" ? detailRowEstimatedHeight : viewport.rowHeight,
      ),
    [detailRowEstimatedHeight, rows, snapshot.renderRowMetrics, viewport.rowHeight],
  );
  const expandedDetailParents = useMemo(() => {
    const parentRowIds = new Set(expandedDetail);
    for (const row of rows) {
      if (row.kind === "detail") parentRowIds.add(row.parentRowId);
    }
    return parentRowIds;
  }, [expandedDetail, rows]);
  const mainIds = columnLayout.visibleMain.map((column: NormalizedColumn<TRow>) => column.id);
  const horizontalWindow = computeHorizontalWindow({
    order: mainIds,
    widths: columnLayout.widths,
    scrollLeft: viewport.scrollLeft,
    containerWidth: viewport.containerWidth,
    prefetchColumns,
  });
  const mainColumns = columnLayout.visibleMain.slice(
    horizontalWindow.firstIndex,
    horizontalWindow.lastIndex + 1,
  );
  const visibleColumnIds = useMemo(
    () => [
      ...columnLayout.visibleStart.map((column: NormalizedColumn<TRow>) => column.id),
      ...columnLayout.visibleMain.map((column: NormalizedColumn<TRow>) => column.id),
      ...columnLayout.visibleEnd.map((column: NormalizedColumn<TRow>) => column.id),
    ],
    [columnLayout.visibleEnd, columnLayout.visibleMain, columnLayout.visibleStart],
  );
  const rangeMembershipPredicates = useMemo(
    () =>
      snapshot.selection.kind === "explicit"
        ? (snapshot.selection.ranges ?? []).map((range: RangeSelection) =>
            createRangeMembershipPredicate(range, rowIdByIndex, visibleColumnIds),
          )
        : [],
    [rowIdByIndex, snapshot.selection, visibleColumnIds],
  );

  return (
    <>
      {rows.map((row, index) => {
        const absoluteIndex = rowsStartIndex + index;
        const rowOffset = rowsStartOffset + (rowMetrics.offsets[index] ?? 0);
        const rowHeight = rowMetrics.heights[index] ?? viewport.rowHeight;
        if (row.kind === "group") {
          return (
            <GroupRow
              key={index}
              rowId={row.rowId}
              level={row.group.level}
              expanded={row.expanded}
              label={String(row.group.key)}
              rowCount={row.group.rowCount}
              aggregations={row.group.aggregations}
              ariaRowIndex={computeAriaRowIndex(absoluteIndex, snapshot.pinnedTop.length)}
              offset={rowOffset}
              height={rowHeight}
              columns={{
                start: columnLayout.visibleStart,
                main: mainColumns,
                end: columnLayout.visibleEnd,
                totalMainCount: columnLayout.visibleMain.length,
              }}
              widths={columnLayout.widths}
              horizontalOffsets={horizontalWindow.offsets}
              horizontalTotalWidth={horizontalWindow.totalWidth}
              scrollLeft={viewport.scrollLeft}
              mainFirstIndex={horizontalWindow.firstIndex}
              onToggle={() => {
                api.toggleGroup(row.rowId);
              }}
            />
          );
        }
        if (row.kind === "detail") {
          if (!renderDetail) return null;
          return (
            <DetailRow
              key={index}
              api={api}
              row={row.row}
              rowId={row.rowId}
              parentRowId={row.parentRowId}
              ariaRowIndex={computeAriaRowIndex(absoluteIndex, snapshot.pinnedTop.length)}
              offset={rowOffset}
              height={rowHeight}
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
            // Keep pool slots keyed by visible index so React recycles row DOM while scrolling.
            key={index}
            api={api}
            row={row.row}
            rowId={rowId}
            snapshot={snapshot}
            absoluteIndex={absoluteIndex}
            rowOffset={rowOffset}
            rowHeight={rowHeight}
            columns={{
              start: columnLayout.visibleStart,
              main: mainColumns,
              end: columnLayout.visibleEnd,
              totalMainCount: columnLayout.visibleMain.length,
            }}
            widths={columnLayout.widths}
            horizontalOffsets={horizontalWindow.offsets}
            horizontalTotalWidth={horizontalWindow.totalWidth}
            scrollLeft={viewport.scrollLeft}
            mainFirstIndex={horizontalWindow.firstIndex}
            rowMap={rowMap}
            interactions={interactions}
            rangeMembershipPredicates={rangeMembershipPredicates}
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
