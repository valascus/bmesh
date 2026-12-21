import { memo, useEffect, useReducer } from "react";
import type { MouseEvent, PointerEvent } from "react";
import type {
  ActionsColumnDef,
  CellFormatConfig,
  CustomColumnDef,
  GridApi,
  NormalizedColumn,
  RowAction,
} from "@bmesh/core";
import { useCustomRenderers } from "../hooks/use-grid-api-context";
import type { GridInteractionHandlers } from "../interactions/use-grid-interactions";
import { useCellFormatComposer } from "../rendering/use-cell-format-composer";
import type { CellFormatComposer } from "../rendering/use-cell-format-composer";
import { handleCellContextMenu } from "../interactions/context-menu-events";
import { ActionsCell } from "./actions-cell";
import { DefaultTextCell, FLASH_DURATION_MS } from "./default-text-cell";
import type { ReactColumnOverlay } from "../types/react-column-overlay";
import type { BMeshSlots, RenderContext } from "../types/bmesh-props";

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
  ariaColIndex: number;
  /** This cell is the grid's focused cell. */
  isFocused: boolean;
  /** The cell's (data) row is selected. */
  isRowSelected: boolean;
  /** The cell is inside an explicit range selection. */
  isInRangeSelection: boolean;
  interactions: GridInteractionHandlers;
  actionsDisplayMax?: number | undefined;
  requestConfirm?: BMeshSlots<TRow>["requestConfirm"];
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
  /** Stable per-cell composer controller (its `flash`/`clearFlash` never change identity). */
  composer: CellFormatComposer;
}

/**
 * Re-renders an overlay/registered cell on each row patch (so the renderer re-reads `getRow`),
 * and on the same tick flashes the public box direction-aware (Phase 13). The flash rides the
 * T0.4 composer via `flash`/`clearFlash`; the timer is cancelled when this pooled node recycles
 * to a new rowId (deps include `rowId`, so the cleanup runs first).
 */
/** True when the event's DOM target is not inside the handling element (a React portal). */
const isPortalEvent = (event: { target: EventTarget; currentTarget: Element }): boolean =>
  !(event.target instanceof Node) || !event.currentTarget.contains(event.target);

const portalInteractionAttrs = <TRow,>(
  api: GridApi<TRow>,
  rowId: string,
  columnId: string,
  interactions: GridInteractionHandlers,
) => {
  const cellRef = { rowId, columnId };
  return {
    onPointerDown: (event: PointerEvent<HTMLDivElement>) => {
      if (isPortalEvent(event)) interactions.onCellPointerDown(cellRef, event);
    },
    onPointerMove: (event: PointerEvent<HTMLDivElement>) => {
      if (isPortalEvent(event)) interactions.onCellPointerMove(cellRef, event);
    },
    onPointerUp: (event: PointerEvent<HTMLDivElement>) => {
      if (isPortalEvent(event)) interactions.onCellPointerUp(cellRef, event);
    },
    onPointerCancel: (event: PointerEvent<HTMLDivElement>) => {
      if (isPortalEvent(event)) interactions.onCellPointerCancel();
    },
    onContextMenu: (event: MouseEvent<HTMLDivElement>) => {
      if (isPortalEvent(event)) handleCellContextMenu(api, rowId, columnId, event);
    },
  };
};

const bumpVersion = (version: number): number => version + 1;

/** Format config per overlay, built once so the composer's effect deps stay stable. */
const cellConfigCache = new WeakMap<object, CellFormatConfig<never> | null>();

const cellConfigOf = <TRow,>(
  overlay: ReactColumnOverlay<TRow> | undefined,
): CellFormatConfig<TRow> | undefined => {
  if (overlay === undefined) return undefined;
  let config = cellConfigCache.get(overlay) as CellFormatConfig<TRow> | null | undefined;
  if (config === undefined) {
    config =
      overlay.cellClassName !== undefined ||
      overlay.cellClassRules !== undefined ||
      overlay.cellStyle !== undefined
        ? {
            ...(overlay.cellClassName !== undefined
              ? { cellClassName: overlay.cellClassName }
              : {}),
            ...(overlay.cellClassRules !== undefined
              ? { cellClassRules: overlay.cellClassRules }
              : {}),
            ...(overlay.cellStyle !== undefined ? { cellStyle: overlay.cellStyle } : {}),
          }
        : null;
    cellConfigCache.set(overlay, config as CellFormatConfig<never> | null);
  }
  return config ?? undefined;
};

const useRowVersionTrigger = <TRow,>({
  api,
  rowId,
  columnId,
  enabled,
  composer,
}: RowVersionTriggerInput<TRow>): void => {
  const [, bump] = useReducer(bumpVersion, 0);
  useEffect(() => {
    if (!enabled) return;
    const tick = () => {
      bump();
      const change = api.getLastChange(rowId, columnId);
      if (change !== undefined) composer.flash(change.direction, FLASH_DURATION_MS);
    };
    const unsubscribe = api.subscribeRow(rowId, tick);
    return () => {
      unsubscribe();
      composer.clearFlash();
    };
  }, [api, rowId, columnId, enabled, composer]);
};

const CellImpl = <TRow,>({
  api,
  rowId,
  row,
  column,
  ariaColIndex,
  isFocused,
  isRowSelected,
  isInRangeSelection,
  interactions,
  actionsDisplayMax,
  requestConfirm,
}: CellProps<TRow>) => {
  // Locale/messages change in place (ADR-0012) and reach mounted cells through the cell/row
  // channels, so they are read at render time instead of being props.
  const snapshot = api.getSnapshot();
  const customRenderers = useCustomRenderers<TRow>();
  const overlay = overlayOf(column);
  const hasOverlayRenderer = overlay?.renderCell != null;
  const subtype = subtypeOf(column);
  const Registered = subtype ? customRenderers[subtype] : undefined;
  const composer = useCellFormatComposer<TRow>({
    api,
    rowId,
    columnId: column.id,
    locale: snapshot.locale,
    messages: snapshot.messages,
    config: cellConfigOf(overlay),
    row,
  });
  const cellFormatRef = composer.ref;
  // Custom/registered renderers re-read the row on each patch and flash via the same composer;
  // DefaultTextCell owns its own flash (its subscribeCell tick). Enable here only for the
  // renderer paths so plain cells keep a single per-cell subscription.
  useRowVersionTrigger({
    api,
    rowId,
    columnId: column.id,
    enabled: hasOverlayRenderer || Registered != null,
    composer,
  });
  const isSelected = isRowSelected || isInRangeSelection;
  let className = "bmesh-cell";
  if (isFocused) className += " bmesh-cell-focused";
  if (isRowSelected) className += " bmesh-cell-selected";
  if (isInRangeSelection) className += " bmesh-cell-range-selected";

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
        isFocused,
        isSelected,
        isInRangeSelection,
      },
    };
  };

  // Pointer and context-menu events on targets inside the cell's DOM are handled by the row's
  // delegated handlers (row-pool). Only cells with app content (renderers, actions) can host a
  // portal, whose events reach this cell through the React tree but not through the DOM — those
  // are handled here, exactly as before delegation.
  const portalAttrs =
    overlay?.renderCell || Registered || actionsOf(column)
      ? portalInteractionAttrs(api, rowId, column.id, interactions)
      : undefined;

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
        data-bmesh-column-id={column.id}
        data-bmesh-column-type={columnTypeOf(column)}
        data-bmesh-focused={isFocused ? "true" : undefined}
        {...portalAttrs}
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
        data-bmesh-column-id={column.id}
        data-bmesh-column-type={columnTypeOf(column)}
        data-bmesh-focused={isFocused ? "true" : undefined}
        {...portalAttrs}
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
        data-bmesh-column-id={column.id}
        data-bmesh-column-type={columnTypeOf(column)}
        {...portalAttrs}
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
      composerRef={cellFormatRef}
      flash={composer.flash}
      clearFlash={composer.clearFlash}
    />
  );
};

/**
 * Memoised: a cell re-renders only when its row, column, position or its own focus/selection/range
 * state changes. Live values reach default text cells through `subscribeCell` (no render) and
 * custom renderers through `subscribeRow`.
 */
(CellImpl as { displayName?: string }).displayName = "Cell";
export const Cell = memo(CellImpl) as typeof CellImpl;
