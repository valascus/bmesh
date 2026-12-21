import { useRef, useState } from "react";
import type {
  AdapterResult,
  ColumnLayoutState,
  Field,
  NormalizedColumn,
  SortClause,
} from "@bmesh/core";
import { computeAriaColIndex } from "../aria/aria-attrs";
import { autosizeColumn } from "../column-ui/autosize";
import {
  clearAllSorts,
  clearColumnSort,
  cycleColumnSort,
  groupColumn,
  hideColumn,
  pinColumnEnd,
  pinColumnStart,
  setColumnSortDirection,
  setColumnWidth,
  ungroupColumn,
  unpinColumn,
} from "../column-ui/column-actions";
import {
  commitColumnReorder,
  crossZoneDropAnnouncement,
  getColumnReorderDrop,
  type ColumnReorderDrop,
  type ColumnReorderTarget,
  type ColumnReorderZone,
} from "../column-ui/reorder";
import { handleHeaderContextMenu } from "../interactions/context-menu-events";
import { cssEscape } from "../interactions/css-escape";
import { readMessage } from "../i18n/read-message";
import { useGridApiContext } from "../hooks/use-grid-api-context";
import { usePortalContainer } from "../hooks/use-grid-options";
import { shallowEqual, useSnapshotSelector as useGridSelector } from "../hooks/use-grid-selector";
import type {
  BMeshSlots,
  ColumnFilterSlotContext,
  ColumnHeaderSlotContext,
  MessageReader,
} from "../types/bmesh-props";
import { HeaderCell, type HeaderReorderEvent } from "./header-cell";
import { useHorizontalColumnWindow, useScrollXStrip } from "./horizontal-window";
import { PinnedColumnPane } from "./pinned-column-pane";

export interface HeaderProps<TRow> {
  prefetchColumns?: number | undefined;
  slots?:
    | Pick<BMeshSlots<TRow>, "renderColumnHeaderControls" | "renderColumnFilterControl">
    | undefined;
  onAnnounce?: ((message: string) => void) | undefined;
}

const headerText = <TRow,>(column: NormalizedColumn<TRow>): string => {
  if (column.kind === "schema") return column.overlay?.header ?? column.column.header ?? column.id;
  return column.overlay.header ?? column.id;
};

const fieldForSort = <TRow,>(column: NormalizedColumn<TRow>): string | undefined => {
  if (column.kind === "schema" && "field" in column.column) return column.column.field;
  return undefined;
};

const sortIndexForColumn = <TRow,>(
  sort: readonly SortClause<TRow>[] | undefined,
  column: NormalizedColumn<TRow>,
): number | undefined => {
  const field = fieldForSort(column);
  if (!field) return undefined;
  const index = sort?.findIndex((clause) => clause.field === field);
  return index === undefined || index < 0 ? undefined : index;
};

const sortForColumn = <TRow,>(
  sort: readonly SortClause<TRow>[] | undefined,
  column: NormalizedColumn<TRow>,
): SortClause<TRow>["direction"] | undefined => {
  const field = fieldForSort(column);
  if (!field) return undefined;
  return sort?.find((clause) => clause.field === field)?.direction;
};

const isHeaderControlTarget = (target: EventTarget | null): boolean =>
  target instanceof Element && target.closest("[data-bmesh-header-control]") !== null;

const zoneForColumn = <TRow,>(
  columnLayout: ColumnLayoutState<TRow>,
  columnId: string,
): ColumnReorderZone => {
  if (columnLayout.visibleStart.some((column) => column.id === columnId)) return "visibleStart";
  if (columnLayout.visibleEnd.some((column) => column.id === columnId)) return "visibleEnd";
  return "visibleMain";
};

const layoutIds = <TRow,>(columnLayout: ColumnLayoutState<TRow>) => ({
  visibleStart: columnLayout.visibleStart.map((column) => column.id),
  visibleMain: columnLayout.visibleMain.map((column) => column.id),
  visibleEnd: columnLayout.visibleEnd.map((column) => column.id),
});

export const Header = <TRow,>({ prefetchColumns = 3, slots, onAnnounce }: HeaderProps<TRow>) => {
  const api = useGridApiContext<TRow>();
  const portalContainer = usePortalContainer(api);
  // Re-render on layout, filters, messages and query-key (sort/group) changes only — never on
  // scroll offsets or selection (INV-9).
  useGridSelector(
    api,
    (current) => ({
      columnLayout: current.columnLayout,
      columnFilters: current.columnFilters,
      messages: current.messages,
      viewQueryKey: (current.queryState as { viewQueryKey?: string }).viewQueryKey,
    }),
    shallowEqual,
  );
  // The header sits outside the Body scroller: its main strip is ONE container that follows the
  // Body's native x-scroll with one transform write per frame (amended D-5).
  const scrollXStrip = useScrollXStrip();
  // Slot contexts expose the snapshot (public API); read it fresh at render.
  const snapshot = api.getSnapshot();
  const {
    layout: columnLayout,
    window: horizontalWindow,
    mainColumns,
  } = useHorizontalColumnWindow(api, prefetchColumns);
  const headerRootRef = useRef<HTMLDivElement | null>(null);
  const columnLayoutRef = useRef(columnLayout);
  columnLayoutRef.current = columnLayout;
  const suppressNextSortClickRef = useRef(false);
  const [dropIndicator, setDropIndicator] = useState<
    { columnId: string; placement: "before" | "after" } | undefined
  >(undefined);
  const dragRef = useRef<
    | {
        columnId: string;
        zone: ColumnReorderZone;
        startClientX: number;
        active: boolean;
        drop?: ColumnReorderDrop | undefined;
      }
    | undefined
  >(undefined);
  const dragCleanupRef = useRef<(() => void) | undefined>(undefined);
  const sort = api.getState().sort;
  const visibleColumnCount =
    columnLayout.visibleStart.length +
    columnLayout.visibleMain.length +
    columnLayout.visibleEnd.length;

  const messages: MessageReader = (key, fallback) => readMessage(snapshot.messages, key, fallback);
  const announceResult = (result: AdapterResult<void>): AdapterResult<void> => {
    if (!result.ok) onAnnounce?.(result.error.message);
    return result;
  };

  const makeActions = (
    column: NormalizedColumn<TRow>,
  ): ColumnHeaderSlotContext<TRow>["actions"] => {
    const field = fieldForSort(column) as Field<TRow> | undefined;
    return {
      cycleSort: (multi) =>
        field ? announceResult(cycleColumnSort(api, field, { multi })) : undefined,
      setSort: (direction) =>
        field ? announceResult(setColumnSortDirection(api, field, direction)) : undefined,
      clearSort: () => (field ? announceResult(clearColumnSort(api, field)) : undefined),
      clearAllSorts: () => announceResult(clearAllSorts(api)),
      groupBy: () => (field ? announceResult(groupColumn(api, field)) : undefined),
      ungroup: () => (field ? announceResult(ungroupColumn(api, field)) : undefined),
      pinStart: () => announceResult(pinColumnStart(api, column.id)),
      pinEnd: () => announceResult(pinColumnEnd(api, column.id)),
      unpin: () => announceResult(unpinColumn(api, column.id)),
      hide: () => announceResult(hideColumn(api, column.id)),
      setWidth: (width) => announceResult(setColumnWidth(api, column.id, width)),
      autosize: () => {
        const gridRoot: ParentNode =
          headerRootRef.current?.closest("[data-bmesh-root]") ?? document;
        const header = gridRoot.querySelector<HTMLElement>(
          `[role="columnheader"][data-bmesh-column-id="${cssEscape(column.id)}"] .bmesh-header-cell-label`,
        );
        if (!header) return;
        const visibleRows = Array.from(
          gridRoot.querySelectorAll<HTMLElement>(
            `[role="gridcell"][data-bmesh-column-id="${cssEscape(column.id)}"]`,
          ),
        );
        autosizeColumn({
          api,
          columnId: column.id,
          header,
          visibleRows,
          measure: (element) =>
            Math.max(element.getBoundingClientRect().width, element.scrollWidth),
        });
      },
    };
  };

  const reorderTargets = (): ColumnReorderTarget[] => {
    const root = headerRootRef.current;
    if (!root) return [];
    return Array.from(
      root.querySelectorAll<HTMLElement>("[role='columnheader'][data-bmesh-reorder-zone]"),
    ).map((element) => {
      const rect = element.getBoundingClientRect();
      return {
        columnId: element.dataset.bmeshColumnId ?? "",
        zone: element.dataset.bmeshReorderZone as ColumnReorderZone,
        left: rect.left,
        right: rect.right,
      };
    });
  };

  const handleReorderPointerDown = (column: NormalizedColumn<TRow>, event: HeaderReorderEvent) => {
    if (isHeaderControlTarget(event.target)) return;
    dragCleanupRef.current?.();
    dragRef.current = {
      columnId: column.id,
      zone: zoneForColumn(columnLayoutRef.current, column.id),
      startClientX: event.clientX,
      active: false,
    };
    const handleWindowMove = (moveEvent: globalThis.PointerEvent) => {
      updateReorderDrag(moveEvent.clientX);
    };
    const handleWindowUp = (upEvent: globalThis.PointerEvent) => {
      updateReorderDrag(upEvent.clientX);
      commitReorderDrag();
    };
    window.addEventListener("pointermove", handleWindowMove);
    window.addEventListener("pointerup", handleWindowUp, { once: true });
    dragCleanupRef.current = () => {
      window.removeEventListener("pointermove", handleWindowMove);
      window.removeEventListener("pointerup", handleWindowUp);
      dragCleanupRef.current = undefined;
    };
  };

  const updateReorderDrag = (clientX: number) => {
    const drag = dragRef.current;
    if (!drag) return;
    if (!drag.active && Math.abs(clientX - drag.startClientX) < 3) return;
    drag.active = true;
    const drop = getColumnReorderDrop({
      draggedColumnId: drag.columnId,
      draggedZone: drag.zone,
      pointerClientX: clientX,
      targets: reorderTargets(),
    });
    drag.drop = drop;
    if (drop.kind === "valid") {
      setDropIndicator({ columnId: drop.targetColumnId, placement: drop.placement });
    } else {
      setDropIndicator(undefined);
    }
  };

  const handleReorderPointerMove = (_column: NormalizedColumn<TRow>, event: HeaderReorderEvent) => {
    updateReorderDrag(event.clientX);
  };

  const commitReorderDrag = () => {
    dragCleanupRef.current?.();
    const drag = dragRef.current;
    dragRef.current = undefined;
    setDropIndicator(undefined);
    if (!drag?.active || !drag.drop) return;
    suppressNextSortClickRef.current = true;
    const result = commitColumnReorder({
      api,
      layout: layoutIds(columnLayoutRef.current),
      draggedColumnId: drag.columnId,
      drop: drag.drop,
    });
    if (!result.committed && result.announcement === crossZoneDropAnnouncement) {
      onAnnounce?.(result.announcement);
    }
  };

  const handleReorderPointerUp = (_column: NormalizedColumn<TRow>, event?: HeaderReorderEvent) => {
    if (event) updateReorderDrag(event.clientX);
    commitReorderDrag();
  };

  const renderCell = (
    column: NormalizedColumn<TRow>,
    ariaColIndex: number,
    style?: React.CSSProperties,
  ) => {
    const width = columnLayout.widths[column.id] ?? 120;
    const label = headerText(column);
    const actions = makeActions(column);
    const field = fieldForSort(column);
    const groupBy = api.getState().groupBy ?? [];
    const grouped = field !== undefined && groupBy.some((clause) => clause.field === field);
    const groupingCapabilities = api.getCapabilities().grouping;
    const canGroup =
      field !== undefined &&
      groupingCapabilities.enabled &&
      (grouped ||
        groupingCapabilities.maxDepth === undefined ||
        groupBy.length < groupingCapabilities.maxDepth);
    const slotContext: ColumnHeaderSlotContext<TRow> = {
      api,
      snapshot,
      column,
      label,
      portalContainer,
      sortDirection: sortForColumn(sort, column),
      sortIndex: sortIndexForColumn(sort, column),
      canSort: field !== undefined,
      canGroup,
      grouped,
      width,
      canHide: visibleColumnCount > 1,
      messages,
      actions,
    };
    const controls = slots?.renderColumnHeaderControls?.(slotContext);
    const operators = api.getEffectiveFilterOperators(column.id);
    const filterContext: ColumnFilterSlotContext<TRow> = {
      api,
      snapshot,
      column,
      label,
      portalContainer,
      model: snapshot.columnFilters?.[column.id],
      operators,
      messages,
      // The filter editor is the input path: debounced (§6.4(b)).
      setModel: (model) => api.setColumnFilter(column.id, model, { debounce: true }),
    };
    const filterControl =
      operators.length > 0 ? slots?.renderColumnFilterControl?.(filterContext) : undefined;
    return (
      <HeaderCell<TRow>
        key={column.id}
        column={column}
        ariaColIndex={ariaColIndex}
        label={label}
        sortDirection={slotContext.sortDirection}
        sortIndex={slotContext.sortIndex}
        width={width}
        style={style}
        controls={controls}
        filterControl={filterControl}
        onSortCycle={actions.cycleSort}
        onWidthChange={actions.setWidth}
        onAutosize={actions.autosize}
        shouldSuppressSortClick={() => {
          if (!suppressNextSortClickRef.current) return false;
          suppressNextSortClickRef.current = false;
          return true;
        }}
        reorderZone={zoneForColumn(columnLayout, column.id)}
        dropIndicator={dropIndicator?.columnId === column.id ? dropIndicator.placement : undefined}
        onReorderPointerDown={(_, event) => handleReorderPointerDown(column, event)}
        onReorderPointerMove={(_, event) => handleReorderPointerMove(column, event)}
        onReorderPointerUp={(_, event) => handleReorderPointerUp(column, event)}
        onContextMenu={(event) => handleHeaderContextMenu(api, column.id, event)}
      />
    );
  };

  return (
    <div ref={headerRootRef} role="row" aria-rowindex={1} className="bmesh-header">
      <PinnedColumnPane side="start">
        {columnLayout.visibleStart.map((column, index) =>
          renderCell(
            column,
            computeAriaColIndex({
              pane: "start",
              index,
              visibleStartCount: columnLayout.visibleStart.length,
              visibleMainCount: columnLayout.visibleMain.length,
            }),
          ),
        )}
      </PinnedColumnPane>
      <div className="bmesh-header-main">
        <div
          ref={scrollXStrip}
          className="bmesh-header-inner"
          style={{ width: horizontalWindow.totalWidth }}
        >
          {mainColumns.map((column, index) => {
            return renderCell(
              column,
              computeAriaColIndex({
                pane: "main",
                index,
                mainFirstIndex: horizontalWindow.firstIndex,
                visibleStartCount: columnLayout.visibleStart.length,
                visibleMainCount: columnLayout.visibleMain.length,
              }),
              {
                position: "absolute",
                insetInlineStart: horizontalWindow.offsets[column.id] ?? 0,
              },
            );
          })}
        </div>
      </div>
      <PinnedColumnPane side="end">
        {columnLayout.visibleEnd.map((column, index) =>
          renderCell(
            column,
            computeAriaColIndex({
              pane: "end",
              index,
              visibleStartCount: columnLayout.visibleStart.length,
              visibleMainCount: columnLayout.visibleMain.length,
            }),
          ),
        )}
      </PinnedColumnPane>
    </div>
  );
};
