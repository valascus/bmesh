import type { ReactNode } from "react";
import {
  memo,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  computeRenderRowMetrics,
  type GridApi,
  type GridSnapshot,
  type RenderRow,
} from "@bmesh/core";
import { computeAriaRowIndex, resolveGridRole } from "../../aria/aria-attrs";
import { useCustomRenderers, useGridApiContext } from "../../hooks/use-grid-api-context";
import { shallowEqual, useGridSelector, useSnapshotSelector } from "../../hooks/use-grid-selector";
import type { GridInteractionHandlers } from "../../interactions/use-grid-interactions";
import { useRowElementMap } from "../../intent/row-element-map";
import type { RowAria } from "../../rendering/row-composer";
import { gridSourceOf, type GridSelectorState, type StructureView } from "../../store/grid-source";
import type { BMeshSlots, DetailRendererContext } from "../../types/bmesh-props";
import { DetailRow } from "../detail-row";
import { GroupRow, type GroupRowProps } from "../group-row";
import { useHorizontalColumnWindow } from "../horizontal-window";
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
}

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
}: BodyRowsProps<TRow>) => {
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
  const { rows, firstIndex, startOffset } = structure;
  const { rowHeight, pinnedTopCount } = env;
  const isTreegrid =
    resolveGridRole({ hasDetailRows: renderDetail !== undefined, grouped: tree.grouped }) ===
    "treegrid";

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
      if (row.kind !== "data" || row.rowId === undefined) return;
      const absoluteIndex = firstIndex + index;
      map.set(row.rowId, {
        rowIndex: computeAriaRowIndex(absoluteIndex, pinnedTopCount),
        displayIndex: absoluteIndex,
        level: isTreegrid ? (row.level ?? 0) + 1 : undefined,
        posInSet: isTreegrid ? row.posInSet : undefined,
        setSize: isTreegrid ? row.setSize : undefined,
        expanded: renderDetail !== undefined ? expandedDetailParents.has(row.rowId) : undefined,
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
    ],
  );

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
  const groupColumns = useMemo(
    () => ({
      start: layout.visibleStart,
      main: mainColumns,
      end: layout.visibleEnd,
      totalMainCount: layout.visibleMain.length,
    }),
    [layout, mainColumns],
  );

  const retained = useRetainedRow(api, structure.windowRowIds, rowRegistry, pinnedTopCount);

  // One keyed array for window rows AND the retained row: a focused row crossing the window edge
  // keeps its element (React moves it by key), so DOM focus survives (INV-12).
  const items: ReactNode[] = rows.map((row, index) => {
    const absoluteIndex = firstIndex + index;
    const top = startOffset + (rowMetrics.offsets[index] ?? 0);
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
          offset={top}
          height={height}
          columns={groupColumns}
          widths={layout.widths}
          horizontalOffsets={columnWindow.offsets}
          horizontalTotalWidth={columnWindow.totalWidth}
          mainFirstIndex={columnWindow.firstIndex}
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
    if (row.rowId === undefined) return null;
    return (
      <VirtualRow
        key={row.rowId}
        rowId={row.rowId}
        top={top}
        height={height}
        columnLayoutVersion={structure.columnLayoutVersion}
        columnWindow={columnWindowTuple}
      />
    );
  });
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
    <BodyContext.Provider value={ctx as BodyContextValue<unknown>}>{items}</BodyContext.Provider>
  );
};

(BodyRowsImpl as { displayName?: string }).displayName = "BodyRows";
export const BodyRows = memo(BodyRowsImpl) as typeof BodyRowsImpl;
