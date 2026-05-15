import { useEffect, useReducer } from "react";
import type { CustomColumnDef, GridApi, NormalizedColumn } from "@bgrid/core";
import { useCustomRenderers } from "../hooks/use-grid-api-context";
import { DefaultTextCell } from "./default-text-cell";
import type { ReactColumnOverlay } from "../types/react-column-overlay";
import type { RenderContext } from "../types/bgrid-props";

export interface CellProps<TRow> {
  api: GridApi<TRow>;
  rowId: string;
  row: TRow;
  column: NormalizedColumn<TRow>;
  ariaColIndex: number;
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

const columnField = <TRow,>(column: NormalizedColumn<TRow>): string => {
  if (column.kind === "schema" && "field" in column.column) return column.column.field;
  return column.id;
};

const useRowVersionTrigger = <TRow,>(api: GridApi<TRow>, rowId: string, enabled: boolean): void => {
  const [, bump] = useReducer((version: number) => version + 1, 0);
  useEffect(() => {
    if (!enabled) return;
    return api.subscribeRow(rowId, bump);
  }, [api, rowId, enabled]);
};

export const Cell = <TRow,>({ api, rowId, row, column, ariaColIndex }: CellProps<TRow>) => {
  const customRenderers = useCustomRenderers<TRow>();
  const overlay = overlayOf(column);
  const hasOverlayRenderer = overlay?.renderCell != null;
  useRowVersionTrigger(api, rowId, hasOverlayRenderer);

  const getRenderData = (): {
    value: unknown;
    currentRow: TRow;
    ctx: RenderContext<TRow>;
  } => {
    const snapshot = api.getSnapshot();
    const value = api.getCellValue(rowId, column.id);
    const currentRow = api.getRow(rowId) ?? row;
    const field = columnField(column);
    return {
      value,
      currentRow,
      ctx: {
        locale: "en-US",
        messages: {},
        now: () => Date.now(),
        gridApi: api,
        isFocused: snapshot.focusedCell?.rowId === rowId && snapshot.focusedCell.field === field,
        isSelected: snapshot.selection.kind === "explicit" && snapshot.selection.rowIds.has(rowId),
        isInRangeSelection: false,
      },
    };
  };

  if (overlay?.renderCell) {
    const { value, currentRow, ctx } = getRenderData();
    return (
      <div
        role="gridcell"
        aria-colindex={ariaColIndex}
        className="bgrid-cell"
        data-column-id={column.id}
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
        role="gridcell"
        aria-colindex={ariaColIndex}
        className="bgrid-cell"
        data-column-id={column.id}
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
      crossField={overlay?.formatValue != null}
      ariaColIndex={ariaColIndex}
    />
  );
};
