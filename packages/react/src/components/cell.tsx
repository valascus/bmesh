import { useEffect, useReducer, useRef } from "react";
import type { MouseEvent, PointerEvent } from "react";
import type {
  ActionsColumnDef,
  CellFormatConfig,
  CustomColumnDef,
  GridApi,
  GridSnapshot,
  NormalizedColumn,
  RowAction,
} from "@hbfs-grid/core";
import { isRowSelected as isDataRowSelected } from "@hbfs-grid/core";
import { useCustomRenderers } from "../hooks/use-grid-api-context";
import type { GridInteractionHandlers } from "../interactions/use-grid-interactions";
import type { RangeMembershipPredicate } from "../interactions/selection-reducer";
import { useCellFormatComposer } from "../rendering/use-cell-format-composer";
import type { CellFlash } from "../rendering/use-cell-format-composer";
import { handleCellContextMenu } from "../interactions/context-menu-events";
import { ActionsCell } from "./actions-cell";
import { DefaultTextCell, FLASH_DURATION_MS } from "./default-text-cell";
import type { ReactColumnOverlay } from "../types/react-column-overlay";
import type { HBFSGridSlots, RenderContext } from "../types/hbfs-grid-props";

const DEFAULT_ACTIONS_DISPLAY_MAX = 2;

const columnTypeOf = <TRow,>(column: NormalizedColumn<TRow>): string => {
  if (column.kind === "schema") return column.column.type;
  return column.overlay.type ?? "custom";
};

const actionsOf = <TRow,>(
  column: NormalizedColumn<TRow>,
): readonly RowAction<TRow>[] | undefined => {
  if (column.kind === "schema" && column.column.type === "actions") {
    return (column.column as ActionsColumnDef<TRow>).actions;
  }
  return undefined;
};

export interface CellProps<TRow> {
  api: GridApi<TRow>;
  rowId: string;
  row: TRow;
  column: NormalizedColumn<TRow>;
  snapshot: GridSnapshot<TRow>;
  ariaColIndex: number;
  interactions: GridInteractionHandlers;
  rangeMembershipPredicates: readonly RangeMembershipPredicate[];
  actionsDisplayMax?: number | undefined;
  requestConfirm?: HBFSGridSlots<TRow>["requestConfirm"];
}

const subtypeOf = <TRow,>(column: NormalizedColumn<TRow>): string | undefined => {
  if (column.kind === "schema" && column.column.type === "custom") {
    return (column.column as CustomColumnDef<TRow>).subtype;
  }
  if (column.kind === "view-only" && column.overlay.type === "custom") {
    return column.overlay.subtype;
  }
  return undefined;
};

const overlayOf = <TRow,>(column: NormalizedColumn<TRow>): ReactColumnOverlay<TRow> | undefined => {
  if (column.kind === "schema") return column.overlay as ReactColumnOverlay<TRow> | undefined;
  return column.overlay as ReactColumnOverlay<TRow>;
};

interface RowVersionTriggerInput<TRow> {
  api: GridApi<TRow>;
  rowId: string;
  columnId: string;
  enabled: boolean;
  flash: CellFlash;
  clearFlash: () => void;
}

/**
 * Re-renders an overlay/registered cell on each row patch (so the renderer re-reads `getRow`),
 * and on the same tick flashes the public box direction-aware (Phase 13). The flash rides the
 * T0.4 composer via `flash`/`clearFlash`; the timer is cancelled when this pooled node recycles
 * to a new rowId (deps include `rowId`, so the cleanup runs first).
 */
const useRowVersionTrigger = <TRow,>({
  api,
  rowId,
  columnId,
  enabled,
  flash,
  clearFlash,
}: RowVersionTriggerInput<TRow>): void => {
  const [, bump] = useReducer((version: number) => version + 1, 0);
  const flashRef = useRef(flash);
  flashRef.current = flash;
  const clearFlashRef = useRef(clearFlash);
  clearFlashRef.current = clearFlash;
  useEffect(() => {
    if (!enabled) return;
    const tick = () => {
      bump();
      const change = api.getLastChange(rowId, columnId);
      if (change !== undefined) flashRef.current(change.direction, FLASH_DURATION_MS);
    };
    const unsubscribe = api.subscribeRow(rowId, tick);
    return () => {
      unsubscribe();
      clearFlashRef.current();
    };
  }, [api, rowId, columnId, enabled]);
};

export const Cell = <TRow,>({
  api,
  rowId,
  row,
  column,
  snapshot,
  ariaColIndex,
  interactions,
  rangeMembershipPredicates,
  actionsDisplayMax,
  requestConfirm,
}: CellProps<TRow>) => {
  const customRenderers = useCustomRenderers<TRow>();
  const overlay = overlayOf(column);
  const hasOverlayRenderer = overlay?.renderCell != null;
  const subtype = subtypeOf(column);
  const Registered = subtype ? customRenderers[subtype] : undefined;
  const cellConfig: CellFormatConfig<TRow> | undefined =
    overlay &&
    (overlay.cellClassName !== undefined ||
      overlay.cellClassRules !== undefined ||
      overlay.cellStyle !== undefined)
      ? {
          ...(overlay.cellClassName !== undefined ? { cellClassName: overlay.cellClassName } : {}),
          ...(overlay.cellClassRules !== undefined
            ? { cellClassRules: overlay.cellClassRules }
            : {}),
          ...(overlay.cellStyle !== undefined ? { cellStyle: overlay.cellStyle } : {}),
        }
      : undefined;
  const {
    ref: cellFormatRef,
    flash: cellFlash,
    clearFlash: cellClearFlash,
  } = useCellFormatComposer<TRow>({
    api,
    rowId,
    columnId: column.id,
    locale: snapshot.locale,
    messages: snapshot.messages,
    config: cellConfig,
  });
  // Custom/registered renderers re-read the row on each patch and flash via the same composer;
  // DefaultTextCell owns its own flash (its subscribeCell tick). Enable here only for the
  // renderer paths so plain cells keep a single per-cell subscription.
  useRowVersionTrigger({
    api,
    rowId,
    columnId: column.id,
    enabled: hasOverlayRenderer || Registered != null,
    flash: cellFlash,
    clearFlash: cellClearFlash,
  });
  const isFocused =
    snapshot.focusedCell?.rowId === rowId && snapshot.focusedCell.columnId === column.id;
  const renderRow = api.getRenderRow(rowId);
  const isRowSelected = renderRow?.kind === "data" && isDataRowSelected(snapshot.selection, rowId);
  const isInRangeSelection =
    snapshot.selection.kind === "explicit" &&
    rangeMembershipPredicates.some((isInRange) => isInRange({ rowId, columnId: column.id }));
  const isSelected = isRowSelected || isInRangeSelection;
  const className = [
    "hbfs-grid-cell",
    isFocused ? "hbfs-grid-cell-focused" : "",
    isRowSelected ? "hbfs-grid-cell-selected" : "",
    isInRangeSelection ? "hbfs-grid-cell-range-selected" : "",
  ]
    .filter(Boolean)
    .join(" ");
  const cellRef = { rowId, columnId: column.id };
  const interactionAttrs = {
    onPointerDown: (event: PointerEvent<HTMLDivElement>) =>
      interactions.onCellPointerDown(cellRef, event),
    onPointerMove: (event: PointerEvent<HTMLDivElement>) =>
      interactions.onCellPointerMove(cellRef, event),
    onPointerUp: (event: PointerEvent<HTMLDivElement>) =>
      interactions.onCellPointerUp(cellRef, event),
    onPointerCancel: () => interactions.onCellPointerCancel(),
    onContextMenu: (event: MouseEvent<HTMLDivElement>) =>
      handleCellContextMenu(api, rowId, column.id, event),
  };

  const getRenderData = (): {
    value: unknown;
    currentRow: TRow;
    ctx: RenderContext<TRow>;
  } => {
    const value = api.getCellValue(rowId, column.id);
    const currentRow = api.getRow(rowId) ?? row;
    return {
      value,
      currentRow,
      ctx: {
        locale: snapshot.locale ?? "en-US",
        messages: snapshot.messages ?? {},
        now: () => Date.now(),
        gridApi: api,
        lastChange: api.getLastChange(rowId, column.id),
        isFocused:
          snapshot.focusedCell?.rowId === rowId && snapshot.focusedCell.columnId === column.id,
        isSelected,
        isInRangeSelection,
      },
    };
  };

  if (overlay?.renderCell) {
    const { value, currentRow, ctx } = getRenderData();
    return (
      <div
        ref={cellFormatRef}
        role="gridcell"
        aria-colindex={ariaColIndex}
        aria-selected={isSelected ? true : undefined}
        aria-current={isFocused ? "true" : undefined}
        tabIndex={isFocused ? -1 : undefined}
        className={className}
        data-hbfs-grid-column-id={column.id}
        data-hbfs-grid-column-type={columnTypeOf(column)}
        data-hbfs-grid-focused={isFocused ? "true" : undefined}
        {...interactionAttrs}
      >
        {overlay.renderCell({ value, row: currentRow, rowId, column, ctx })}
      </div>
    );
  }

  if (Registered) {
    const { value, currentRow, ctx } = getRenderData();
    return (
      <div
        ref={cellFormatRef}
        role="gridcell"
        aria-colindex={ariaColIndex}
        aria-selected={isSelected ? true : undefined}
        aria-current={isFocused ? "true" : undefined}
        tabIndex={isFocused ? -1 : undefined}
        className={className}
        data-hbfs-grid-column-id={column.id}
        data-hbfs-grid-column-type={columnTypeOf(column)}
        data-hbfs-grid-focused={isFocused ? "true" : undefined}
        {...interactionAttrs}
      >
        <Registered value={value} row={currentRow} rowId={rowId} column={column} ctx={ctx} />
      </div>
    );
  }

  const rowActions = actionsOf(column);
  if (rowActions) {
    const currentRow = api.getRow(rowId) ?? row;
    return (
      <div
        role="gridcell"
        aria-colindex={ariaColIndex}
        className={className}
        data-hbfs-grid-column-id={column.id}
        data-hbfs-grid-column-type={columnTypeOf(column)}
        {...interactionAttrs}
      >
        <ActionsCell
          api={api}
          row={currentRow}
          rowId={rowId}
          actions={rowActions}
          displayMax={actionsDisplayMax ?? DEFAULT_ACTIONS_DISPLAY_MAX}
          {...(requestConfirm ? { requestConfirm } : {})}
        />
      </div>
    );
  }

  return (
    <DefaultTextCell
      api={api}
      rowId={rowId}
      columnId={column.id}
      columnType={columnTypeOf(column)}
      crossField={overlay?.formatValue != null}
      ariaColIndex={ariaColIndex}
      ariaSelected={isSelected}
      ariaCurrent={isFocused}
      className={className}
      dataFocused={isFocused}
      interactions={interactionAttrs}
      composerRef={cellFormatRef}
      flash={cellFlash}
      clearFlash={cellClearFlash}
    />
  );
};
