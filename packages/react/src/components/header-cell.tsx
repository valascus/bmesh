import { useEffect, useRef } from "react";
import type { CSSProperties, KeyboardEvent, MouseEvent, PointerEvent, ReactNode } from "react";
import type { NormalizedColumn, SortClause } from "@bmesh/core";
import { computeAriaSort } from "../aria/aria-attrs";
import {
  commitColumnResizeKey,
  createColumnResizeSession,
  maxColumnWidth,
  minColumnWidth,
  type ColumnResizeSession,
} from "../column-ui/resize";
import { useGridMessages } from "../i18n/use-grid-messages";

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
  onReorderPointerUp?: ((columnId: string, event: HeaderReorderEvent) => void) | undefined;
  onContextMenu?: ((event: MouseEvent<HTMLDivElement>) => void) | undefined;
  reorderZone?: string | undefined;
  dropIndicator?: "before" | "after" | undefined;
}

const stopPropagation = (event: { stopPropagation(): void }): void => event.stopPropagation();

/** The resize guide line (R-PRO-26): styles.css draws it while the Root carries the variable. */
const guide = (handle: Element, x?: number): void => {
  const root = handle.closest<HTMLElement>(".bmesh-root");
  root?.style.setProperty(
    "--bmesh-resize-x",
    x === undefined ? "" : `${x - root.getBoundingClientRect().left}px`,
  );
};

/** App controls inside a header cell: their clicks neither sort the column nor start a drag. */
const headerControl = (className: string, children: ReactNode): ReactNode =>
  children ? (
    <span
      className={className}
      data-bmesh-header-control=""
      onClick={stopPropagation}
      onPointerDown={stopPropagation}
      onMouseDown={stopPropagation}
    >
      {children}
    </span>
  ) : null;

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
  onReorderPointerUp,
  onContextMenu,
  reorderZone,
  dropIndicator,
}: HeaderCellProps<TRow>) => {
  const format = useGridMessages();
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
    if ((event.target as HTMLElement).closest("[data-bmesh-header-control]")) return;
    if ((event.target as HTMLElement).closest("[data-bmesh-resize-handle]")) return;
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
    // The line stands where the column's edge will be, clamps included.
    const next = session.move(event.clientX);
    guide(event.currentTarget, event.clientX - next.delta + next.width - width);
  };

  const handleResizePointerUp = (event: PointerEvent<HTMLSpanElement>) => {
    const session = resizeSessionRef.current;
    if (!session) return;
    event.preventDefault();
    event.stopPropagation();
    session.commit();
    guide(event.currentTarget);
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

  const className = `bmesh-header-cell${
    dropIndicator === undefined ? "" : ` bmesh-header-cell-drop-${dropIndicator}`
  }`;

  return (
    <div
      role="columnheader"
      aria-colindex={ariaColIndex}
      aria-sort={computeAriaSort(sortDirection)}
      aria-describedby={sortIndex !== undefined ? `bmesh-sort-index-${column.id}` : undefined}
      ref={rootRef}
      className={className}
      data-bmesh-column-id={column.id}
      data-bmesh-column-type={columnTypeOf(column)}
      data-bmesh-sort-direction={sortDirection}
      data-bmesh-reorder-zone={reorderZone}
      style={{ width, ...style }}
      tabIndex={-1}
      onClick={handleClick}
      onContextMenu={onContextMenu}
      onPointerUp={handleReorderPointerUp}
    >
      <span className="bmesh-header-cell-label">{label}</span>
      {sortIndex !== undefined ? (
        <span
          id={`bmesh-sort-index-${column.id}`}
          className="bmesh-header-sort-index"
          aria-label={format("bmesh.header.sortPriority", { position: sortIndex + 1 })}
        >
          {sortIndex + 1}
        </span>
      ) : null}
      {headerControl("bmesh-header-cell-controls", controls)}
      {headerControl("bmesh-header-cell-filter-control", filterControl)}
      {onWidthChange ? (
        <span
          role="separator"
          aria-orientation="vertical"
          aria-label={format("bmesh.header.resize", { label })}
          aria-valuemin={minColumnWidth}
          aria-valuemax={maxColumnWidth}
          aria-valuenow={width}
          tabIndex={-1}
          className="bmesh-column-resize-handle"
          data-bmesh-header-control=""
          data-bmesh-resize-handle=""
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
