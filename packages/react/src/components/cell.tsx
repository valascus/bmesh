import { useEffect, useReducer } from "react";
import type { PointerEvent } from "react";
import type {
  CellFormatConfig,
  CustomColumnDef,
  GridApi,
  GridSnapshot,
  NormalizedColumn,
} from "@bgrid/core";
import { useCustomRenderers } from "../hooks/use-grid-api-context";
import type { GridInteractionHandlers } from "../interactions/use-grid-interactions";
import type { RangeMembershipPredicate } from "../interactions/selection-reducer";
import { useCellFormatComposer } from "../rendering/use-cell-format-composer";
import { DefaultTextCell } from "./default-text-cell";
import type { ReactColumnOverlay } from "../types/react-column-overlay";
import type { RenderContext } from "../types/bgrid-props";

const columnTypeOf = <TRow,>(column: NormalizedColumn<TRow>): string => {
  if (column.kind === "schema") return column.column.type;
  return column.overlay.type ?? "custom";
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

const useRowVersionTrigger = <TRow,>(api: GridApi<TRow>, rowId: string, enabled: boolean): void => {
  const [, bump] = useReducer((version: number) => version + 1, 0);
  useEffect(() => {
    if (!enabled) return;
    return api.subscribeRow(rowId, bump);
  }, [api, rowId, enabled]);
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
}: CellProps<TRow>) => {
  const customRenderers = useCustomRenderers<TRow>();
  const overlay = overlayOf(column);
  const hasOverlayRenderer = overlay?.renderCell != null;
  useRowVersionTrigger(api, rowId, hasOverlayRenderer);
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
  const cellFormatRef = useCellFormatComposer<TRow>({
    api,
    rowId,
    columnId: column.id,
    locale: snapshot.locale,
    messages: snapshot.messages,
    config: cellConfig,
  });
  const isFocused =
    snapshot.focusedCell?.rowId === rowId && snapshot.focusedCell.columnId === column.id;
  const isRowSelected =
    snapshot.selection.kind === "explicit" && snapshot.selection.rowIds.has(rowId);
  const isInRangeSelection =
    snapshot.selection.kind === "explicit" &&
    rangeMembershipPredicates.some((isInRange) => isInRange({ rowId, columnId: column.id }));
  const isSelected = isRowSelected || isInRangeSelection;
  const className = [
    "bgrid-cell",
    isFocused ? "bgrid-cell-focused" : "",
    isRowSelected ? "bgrid-cell-selected" : "",
    isInRangeSelection ? "bgrid-cell-range-selected" : "",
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
        data-bgrid-column-id={column.id}
        data-bgrid-column-type={columnTypeOf(column)}
        data-bgrid-focused={isFocused ? "true" : undefined}
        {...interactionAttrs}
      >
        {overlay.renderCell({ value, row: currentRow, rowId, column, ctx })}
      </div>
    );
  }

  const subtype = subtypeOf(column);
  const Registered = subtype ? customRenderers[subtype] : undefined;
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
        data-bgrid-column-id={column.id}
        data-bgrid-column-type={columnTypeOf(column)}
        data-bgrid-focused={isFocused ? "true" : undefined}
        {...interactionAttrs}
      >
        <Registered value={value} row={currentRow} rowId={rowId} column={column} ctx={ctx} />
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
    />
  );
};
