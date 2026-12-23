import { useLayoutEffect, useRef, useState } from "react";
import type { AdapterResult, ColumnLayoutState, Field, NormalizedColumn } from "@bmesh/core";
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
import { columnHeaderOf, visibleColumnsOf } from "../columns/column-facts";
import { overlayOf } from "./body/custom-cell";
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
import {
  useHorizontalColumnWindow,
  useScrollXController,
  useScrollXPane,
} from "./horizontal-window";
import { PinnedColumnPane } from "./pinned-column-pane";

export interface HeaderProps<TRow> {
  prefetchColumns?: number | undefined;
  slots?:
    | Pick<BMeshSlots<TRow>, "renderColumnHeaderControls" | "renderColumnFilterControl">
    | undefined;
  onAnnounce?: ((message: string) => void) | undefined;
}

const fieldForSort = <TRow,>(column: NormalizedColumn<TRow>): string | undefined => {
  if (column.kind === "schema" && "field" in column.column) return column.column.field;
  return undefined;
};

const isHeaderControlTarget = (target: EventTarget | null): boolean =>
  target instanceof Element && target.closest("[data-bmesh-header-control]") !== null;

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
  // The header sits outside the Body scroller: its main strip is ONE container that structural
  // CSS (or one write per frame, see `createScrollXController`) moves with the Body (D-5).
  const scrollXPane = useScrollXPane();
  // Slot contexts expose the snapshot (public API); read it fresh at render.
  const snapshot = api.getSnapshot();
  const {
    layout: columnLayout,
    window: horizontalWindow,
    mainColumns,
  } = useHorizontalColumnWindow(api, prefetchColumns);
  // Visible-first (`ScrollXController.widen`).
  const scrollX = useScrollXController();
  const [wide, setWide] = useState(() => scrollX === null || scrollX.isWide());
  useLayoutEffect(() => scrollX?.onWiden(() => setWide(true)), [scrollX]);
  const startCount = columnLayout.visibleStart.length;
  const headerRootRef = useRef<HTMLDivElement | null>(null);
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

  const messages: MessageReader = (key, fallback) => readMessage(snapshot.messages, key, fallback);
  const announceResult = (result: AdapterResult<void>): AdapterResult<void> => {
    if (!result.ok) onAnnounce?.(result.error.message);
    return result;
  };

  const makeActions = (
    column: NormalizedColumn<TRow>,
  ): ColumnHeaderSlotContext<TRow>["actions"] => {
    const field = fieldForSort(column) as Field<TRow> | undefined;
    const onField = (run: (field: Field<TRow>) => AdapterResult<void>) =>
      field ? announceResult(run(field)) : undefined;
    return {
      cycleSort: (multi) => onField((f) => cycleColumnSort(api, f, { multi })),
      setSort: (direction) => onField((f) => setColumnSortDirection(api, f, direction)),
      clearSort: () => onField((f) => clearColumnSort(api, f)),
      clearAllSorts: () => announceResult(clearAllSorts(api)),
      groupBy: () => onField((f) => groupColumn(api, f)),
      ungroup: () => onField((f) => ungroupColumn(api, f)),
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

  const reorderTargets = (): ColumnReorderTarget[] =>
    Array.from(
      headerRootRef.current?.querySelectorAll<HTMLElement>("[data-bmesh-reorder-zone]") ?? [],
      (element) => {
        const { left, right } = element.getBoundingClientRect();
        const { bmeshColumnId: columnId = "", bmeshReorderZone: zone } = element.dataset;
        return { columnId, zone: zone as ColumnReorderZone, left, right };
      },
    );

  const handleReorderPointerDown = (
    column: NormalizedColumn<TRow>,
    zone: ColumnReorderZone,
    event: HeaderReorderEvent,
  ) => {
    if (isHeaderControlTarget(event.target)) return;
    dragCleanupRef.current?.();
    dragRef.current = {
      columnId: column.id,
      zone,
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

  const commitReorderDrag = () => {
    dragCleanupRef.current?.();
    const drag = dragRef.current;
    dragRef.current = undefined;
    setDropIndicator(undefined);
    if (!drag?.active || !drag.drop) return;
    suppressNextSortClickRef.current = true;
    const result = commitColumnReorder({
      api,
      layout: layoutIds(api.getSnapshot().columnLayout),
      draggedColumnId: drag.columnId,
      drop: drag.drop,
    });
    if (!result.committed && result.announcement === crossZoneDropAnnouncement) {
      onAnnounce?.(result.announcement);
    }
  };

  const renderCell = (
    column: NormalizedColumn<TRow>,
    ariaColIndex: number,
    zone: ColumnReorderZone,
    style?: React.CSSProperties,
  ) => {
    const width = columnLayout.widths[column.id] ?? 120;
    const own = overlayOf(column)?.renderHeader?.({ api, announce: onAnnounce });
    if (own) {
      const place = { column, ariaColIndex, width, style };
      return <HeaderCell<TRow> key={column.id} {...place} label={own} />;
    }
    const label = columnHeaderOf(column);
    const actions = makeActions(column);
    const field = fieldForSort(column);
    const sortIndex =
      field === undefined ? -1 : (sort?.findIndex((clause) => clause.field === field) ?? -1);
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
      sortDirection: sort?.[sortIndex]?.direction,
      sortIndex: sortIndex < 0 ? undefined : sortIndex,
      canSort: field !== undefined,
      canGroup,
      grouped,
      width,
      // A row of nothing but checkboxes is no grid.
      canHide: visibleColumnsOf(columnLayout).filter((c) => !overlayOf(c)?.renderHeader).length > 1,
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
        reorderZone={zone}
        dropIndicator={dropIndicator?.columnId === column.id ? dropIndicator.placement : undefined}
        onReorderPointerDown={(_, event) => handleReorderPointerDown(column, zone, event)}
        onReorderPointerUp={(_, event) => {
          updateReorderDrag(event.clientX);
          commitReorderDrag();
        }}
        onContextMenu={(event) => handleHeaderContextMenu(api, column.id, event)}
      />
    );
  };

  return (
    <div
      ref={headerRootRef}
      role="row"
      aria-rowindex={1}
      className="bmesh-header"
      data-bmesh-settling={wide ? undefined : ""}
    >
      <PinnedColumnPane side="start">
        {columnLayout.visibleStart.map((column, index) =>
          renderCell(column, index + 1, "visibleStart"),
        )}
      </PinnedColumnPane>
      <div className="bmesh-header-main">
        <div
          ref={scrollXPane}
          className="bmesh-header-inner"
          style={{ width: horizontalWindow.totalWidth }}
        >
          {mainColumns.map((column, index) => {
            const offset = horizontalWindow.offsets[column.id] ?? 0;
            if (!wide && offset > globalThis.innerWidth) return null;
            return renderCell(
              column,
              startCount + horizontalWindow.firstIndex + index + 1,
              "visibleMain",
              {
                insetInlineStart: offset,
              },
            );
          })}
        </div>
      </div>
      <PinnedColumnPane side="end">
        {columnLayout.visibleEnd.map((column, index) =>
          renderCell(
            column,
            startCount + columnLayout.visibleMain.length + index + 1,
            "visibleEnd",
          ),
        )}
      </PinnedColumnPane>
    </div>
  );
};
