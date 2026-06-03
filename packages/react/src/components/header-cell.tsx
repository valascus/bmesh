import { useEffect, useRef } from "react";
import type { CSSProperties, KeyboardEvent, MouseEvent, PointerEvent, ReactNode } from "react";
import type { NormalizedColumn, SortClause } from "@hbfs-grid/core";
import { computeAriaSort } from "../aria/aria-attrs";
import {
  commitColumnResizeKey,
  createColumnResizeSession,
  maxColumnWidth,
  minColumnWidth,
  type ColumnResizeSession,
} from "../column-ui/resize";

const columnTypeOf = <TRow,>(column: NormalizedColumn<TRow>): string => {
  if (column.kind === "schema") return column.column.type;
  return column.overlay.type ?? "custom";
};

export interface HeaderReorderEvent {
  clientX: number;
  target: EventTarget | null;
}

export interface HeaderCellProps<TRow> {
  column: NormalizedColumn<TRow>;
  ariaColIndex: number;
  label: string;
  sortDirection?: SortClause<TRow>["direction"] | undefined;
  sortIndex?: number | undefined;
  width: number;
  style?: CSSProperties | undefined;
  controls?: ReactNode | undefined;
  filterControl?: ReactNode | undefined;
  onSortCycle?: ((multi: boolean) => void) | undefined;
  onWidthChange?: ((width: number) => void) | undefined;
  onAutosize?: (() => void) | undefined;
  shouldSuppressSortClick?: (() => boolean) | undefined;
  onReorderPointerDown?: ((columnId: string, event: HeaderReorderEvent) => void) | undefined;
  onReorderPointerMove?: ((columnId: string, event: HeaderReorderEvent) => void) | undefined;
  onReorderPointerUp?: ((columnId: string, event: HeaderReorderEvent) => void) | undefined;
  onContextMenu?: ((event: MouseEvent<HTMLDivElement>) => void) | undefined;
  reorderZone?: string | undefined;
  dropIndicator?: "before" | "after" | undefined;
}

export const HeaderCell = <TRow,>({
  column,
  ariaColIndex,
  label,
  sortDirection,
  sortIndex,
  width,
  style,
  controls,
  filterControl,
  onSortCycle,
  onWidthChange,
  onAutosize,
  shouldSuppressSortClick,
  onReorderPointerDown,
  onReorderPointerMove,
  onReorderPointerUp,
  onContextMenu,
  reorderZone,
  dropIndicator,
}: HeaderCellProps<TRow>) => {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const resizeSessionRef = useRef<ColumnResizeSession | undefined>(undefined);

  useEffect(() => {
    const element = rootRef.current;
    if (!element || !onReorderPointerDown) return;
    const start = (event: globalThis.PointerEvent) => {
      onReorderPointerDown(column.id, event);
    };
    element.addEventListener("pointerdown", start);
    return () => {
      element.removeEventListener("pointerdown", start);
    };
  }, [column.id, onReorderPointerDown]);

  const handleClick = (event: MouseEvent<HTMLDivElement>) => {
    if (!onSortCycle) return;
    if ((event.target as HTMLElement).closest("[data-hbfs-grid-header-control]")) return;
    if ((event.target as HTMLElement).closest("[data-hbfs-grid-resize-handle]")) return;
    if (shouldSuppressSortClick?.()) return;
    onSortCycle(event.shiftKey);
  };

  const handleResizePointerDown = (event: PointerEvent<HTMLSpanElement>) => {
    if (!onWidthChange) return;
    event.preventDefault();
    event.stopPropagation();
    resizeSessionRef.current = createColumnResizeSession({
      api: { setColumnWidth: (_columnId, nextWidth) => onWidthChange(nextWidth) },
      columnId: column.id,
      startClientX: event.clientX,
      startWidth: width,
    });
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const handleResizePointerMove = (event: PointerEvent<HTMLSpanElement>) => {
    const session = resizeSessionRef.current;
    if (!session) return;
    event.preventDefault();
    event.stopPropagation();
    session.move(event.clientX);
  };

  const handleResizePointerUp = (event: PointerEvent<HTMLSpanElement>) => {
    const session = resizeSessionRef.current;
    if (!session) return;
    event.preventDefault();
    event.stopPropagation();
    session.commit();
    resizeSessionRef.current = undefined;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const handleResizeKeyDown = (event: KeyboardEvent<HTMLSpanElement>) => {
    if (!onWidthChange) return;
    const result = commitColumnResizeKey({
      api: { setColumnWidth: (_columnId, nextWidth) => onWidthChange(nextWidth) },
      columnId: column.id,
      currentWidth: width,
      key: event.key,
      shiftKey: event.shiftKey,
    });
    if (!result.handled) return;
    event.preventDefault();
    event.stopPropagation();
  };

  const handleReorderPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    onReorderPointerUp?.(column.id, event);
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const className = [
    "hbfs-grid-header-cell",
    dropIndicator === "before" ? "hbfs-grid-header-cell-drop-before" : "",
    dropIndicator === "after" ? "hbfs-grid-header-cell-drop-after" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      role="columnheader"
      aria-colindex={ariaColIndex}
      aria-sort={computeAriaSort(sortDirection)}
      aria-describedby={sortIndex !== undefined ? `hbfs-grid-sort-index-${column.id}` : undefined}
      ref={rootRef}
      className={className}
      data-hbfs-grid-column-id={column.id}
      data-hbfs-grid-column-type={columnTypeOf(column)}
      data-hbfs-grid-sort-direction={sortDirection}
      data-hbfs-grid-reorder-zone={reorderZone}
      style={{ width, ...style }}
      onClick={handleClick}
      onContextMenu={onContextMenu}
      onPointerMove={(event) => onReorderPointerMove?.(column.id, event)}
      onPointerUp={handleReorderPointerUp}
    >
      <span className="hbfs-grid-header-cell-label">{label}</span>
      {sortIndex !== undefined ? (
        <span
          id={`hbfs-grid-sort-index-${column.id}`}
          className="hbfs-grid-header-sort-index"
          aria-label={`Sort priority ${sortIndex + 1}`}
        >
          {sortIndex + 1}
        </span>
      ) : null}
      {controls ? (
        <span
          className="hbfs-grid-header-cell-controls"
          data-hbfs-grid-header-control=""
          onClick={(event) => event.stopPropagation()}
          onPointerDown={(event) => event.stopPropagation()}
          onMouseDown={(event) => event.stopPropagation()}
        >
          {controls}
        </span>
      ) : null}
      {filterControl ? (
        <span
          className="hbfs-grid-header-cell-filter-control"
          data-hbfs-grid-header-control=""
          onClick={(event) => event.stopPropagation()}
          onPointerDown={(event) => event.stopPropagation()}
          onMouseDown={(event) => event.stopPropagation()}
        >
          {filterControl}
        </span>
      ) : null}
      {onWidthChange ? (
        <span
          role="separator"
          aria-orientation="vertical"
          aria-label={`Resize ${label}`}
          aria-valuemin={minColumnWidth}
          aria-valuemax={maxColumnWidth}
          aria-valuenow={width}
          tabIndex={0}
          className="hbfs-grid-column-resize-handle"
          data-hbfs-grid-header-control=""
          data-hbfs-grid-resize-handle=""
          onPointerDown={handleResizePointerDown}
          onPointerMove={handleResizePointerMove}
          onPointerUp={handleResizePointerUp}
          onPointerCancel={handleResizePointerUp}
          onDoubleClick={onAutosize}
          onKeyDown={handleResizeKeyDown}
        />
      ) : null}
    </div>
  );
};
