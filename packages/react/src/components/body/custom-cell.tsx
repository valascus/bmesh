import { memo, useCallback, useEffect, useReducer, useSyncExternalStore } from "react";
import type { CSSProperties, MouseEvent, PointerEvent } from "react";
import type {
  ActionsColumnDef,
  BMeshMessages,
  CellFormatConfig,
  CustomColumnDef,
  GridApi,
  NormalizedColumn,
  RowAction,
} from "@bmesh/core";
import { gridOptionsOf } from "../../hooks/grid-options";
import { readMessage } from "../../i18n/read-message";
import { handleCellContextMenu } from "../../interactions/context-menu-events";
import type { GridInteractionHandlers } from "../../interactions/use-grid-interactions";
import { useCellFormatComposer } from "../../rendering/use-cell-format-composer";
import { isTruncateColumn } from "../../interactions/truncation-tooltip";
import type { CellFormatComposer } from "../../rendering/use-cell-format-composer";
import { gridSourceOf } from "../../store/grid-source";
import type { BMeshSlots, RenderContext } from "../../types/bmesh-props";
import type { CustomRendererRegistry, ReactColumnOverlay } from "../../types/react-column-overlay";
import { ActionsCell } from "../actions-cell";

/** Default flash duration; mirrors the `--bmesh-cell-flash-duration` theme token (Phase 13). */
export const FLASH_DURATION_MS = 600;

const DEFAULT_ACTIONS_DISPLAY_MAX = 2;

export const columnTypeOf = <TRow,>(column: NormalizedColumn<TRow>): string => {
  if (column.kind === "schema") return column.column.type;
  return column.overlay.type ?? "custom";
};

export const actionsOf = <TRow,>(
  column: NormalizedColumn<TRow>,
): readonly RowAction<TRow>[] | undefined => {
  if (column.kind === "schema" && column.column.type === "actions") {
    return (column.column as ActionsColumnDef<TRow>).actions;
  }
  return undefined;
};

const subtypeOf = <TRow,>(column: NormalizedColumn<TRow>): string | undefined => {
  if (column.kind === "schema" && column.column.type === "custom") {
    return (column.column as CustomColumnDef<TRow>).subtype;
  }
  if (column.kind === "view-only" && column.overlay.type === "custom") {
    return column.overlay.subtype;
  }
  return undefined;
};

export const overlayOf = <TRow,>(
  column: NormalizedColumn<TRow>,
): ReactColumnOverlay<TRow> | undefined => {
  if (column.kind === "schema") return column.overlay as ReactColumnOverlay<TRow> | undefined;
  return column.overlay as ReactColumnOverlay<TRow>;
};

/** Format config per overlay, built once so the composer's effect deps stay stable. */
const cellConfigCache = new WeakMap<object, CellFormatConfig<never> | null>();

export const cellConfigOf = <TRow,>(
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

/**
 * True when a column needs a component cell: an app renderer (overlay `renderCell` or a registered
 * subtype), row actions, or per-cell format rules. Every other column is a host-element text cell
 * written by its row (row-cells.tsx).
 */
export const isComponentColumn = <TRow,>(
  column: NormalizedColumn<TRow>,
  registry: CustomRendererRegistry<TRow>,
): boolean => {
  const overlay = overlayOf(column);
  if (overlay?.renderCell != null) return true;
  const subtype = subtypeOf(column);
  if (subtype !== undefined && registry[subtype] != null) return true;
  if (actionsOf(column) !== undefined) return true;
  return cellConfigOf(overlay) !== undefined;
};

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

const bump = (version: number): number => version + 1;

/** Re-renders an app renderer on each row patch and flashes the cell box (Phase 13). */
const useRowTick = <TRow,>(
  api: GridApi<TRow>,
  rowId: string,
  columnId: string,
  composer: CellFormatComposer,
  enabled: boolean,
): void => {
  const [, tick] = useReducer(bump, 0);
  useEffect(() => {
    if (!enabled) return;
    // A change flashes once: a refetch that repaints the row later is not that live change again.
    let flashed: unknown;
    const onTick = () => {
      tick();
      const change = api.getLastChange(rowId, columnId);
      if (change !== undefined && change !== flashed) {
        composer.flash(change.direction, FLASH_DURATION_MS);
      }
      flashed = change;
    };
    const unsubscribe = api.subscribeRow(rowId, onTick);
    return () => {
      unsubscribe();
      composer.clearFlash();
    };
  }, [api, rowId, columnId, composer, enabled]);
};

/**
 * The cell's own slice of the row state as a primitive (focused, selected, in range), so a cell
 * re-renders only when its renderer context changes — never on another row's or cell's change.
 */
const useCellFlags = <TRow,>(
  api: GridApi<TRow>,
  rowId: string,
  columnId: string,
  visibleIndex: number,
): number => {
  const source = gridSourceOf(api);
  const subscribe = useCallback(
    (listener: () => void) => source.subscribeRowState(rowId, listener),
    [source, rowId],
  );
  const get = (): number => {
    const state = source.getRowState(rowId);
    const focused = state.focusedColumnId === columnId ? 1 : 0;
    const selected = state.selected ? 2 : 0;
    const ranged = state.rangeSpans.some(
      ([start, end]) => visibleIndex >= start && visibleIndex <= end,
    )
      ? 4
      : 0;
    return focused | selected | ranged;
  };
  return useSyncExternalStore(subscribe, get, get);
};

export interface CustomCellProps<TRow> {
  api: GridApi<TRow>;
  rowId: string;
  column: NormalizedColumn<TRow>;
  ariaColIndex: number;
  /** Main-pane position (absolute); undefined for pinned panes. Primitives keep memo effective. */
  left: number | undefined;
  width: number | undefined;
  interactions: GridInteractionHandlers;
  registry: CustomRendererRegistry<TRow>;
  locale: string | undefined;
  messages: BMeshMessages | undefined;
  actionsDisplayMax?: number | undefined;
  requestConfirm?: BMeshSlots<TRow>["requestConfirm"] | undefined;
}

/**
 * A component cell: an app renderer, row actions or a cell with format rules. Its props are
 * stable across parent re-renders (memo), so it never remounts on a parent identity change
 * (T-RN-11). It re-renders on its row's patches and on its own focus/selection flags.
 */
const CustomCellImpl = <TRow,>({
  api,
  rowId,
  column,
  ariaColIndex,
  left,
  width,
  interactions,
  registry,
  locale,
  messages,
  actionsDisplayMax,
  requestConfirm,
}: CustomCellProps<TRow>) => {
  const overlay = overlayOf(column);
  const subtype = subtypeOf(column);
  const Registered = subtype ? registry[subtype] : undefined;
  const rowActions = actionsOf(column);
  const hasRenderer = overlay?.renderCell != null || Registered != null;
  const composer = useCellFormatComposer<TRow>({
    api,
    rowId,
    columnId: column.id,
    locale,
    messages,
    config: cellConfigOf(overlay),
  });
  useRowTick(api, rowId, column.id, composer, hasRenderer || rowActions !== undefined);
  const flags = useCellFlags(api, rowId, column.id, ariaColIndex - 1);
  const isFocused = (flags & 1) !== 0;
  const isRowSelected = (flags & 2) !== 0;
  const isInRangeSelection = (flags & 4) !== 0;
  const portalAttrs =
    hasRenderer || rowActions
      ? portalInteractionAttrs(api, rowId, column.id, interactions)
      : undefined;

  const style: CSSProperties | undefined =
    left === undefined
      ? width === undefined
        ? undefined
        : { inlineSize: width }
      : { position: "absolute", insetInlineStart: left, inlineSize: width, blockSize: "100%" };
  const common = {
    ref: composer.ref,
    role: "gridcell",
    "aria-colindex": ariaColIndex,
    className: "bmesh-cell",
    style,
    "data-bmesh-column-id": column.id,
    "data-bmesh-column-type": columnTypeOf(column),
    ...(isTruncateColumn(column) ? { "data-bmesh-truncate": "" } : {}),
    ...portalAttrs,
  } as const;

  if (hasRenderer) {
    const ctx: RenderContext<TRow> = {
      locale: locale ?? "en-US",
      messages: messages ?? {},
      now: () => Date.now(),
      gridApi: api,
      lastChange: api.getLastChange(rowId, column.id),
      isFocused,
      isSelected: isRowSelected || isInRangeSelection,
      isInRangeSelection,
    };
    const value = api.getCellValue(rowId, column.id);
    const row = api.getRow(rowId) as TRow;
    return (
      <div {...common}>
        {overlay?.renderCell
          ? overlay.renderCell({ value, row, rowId, column, ctx })
          : Registered && (
              <Registered value={value} row={row} rowId={rowId} column={column} ctx={ctx} />
            )}
      </div>
    );
  }

  if (rowActions) {
    const row = api.getRow(rowId) as TRow;
    return (
      <div {...common}>
        <ActionsCell
          api={api}
          row={row}
          rowId={rowId}
          actions={rowActions}
          displayMax={actionsDisplayMax ?? DEFAULT_ACTIONS_DISPLAY_MAX}
          rowName={
            gridOptionsOf(api).get("interaction")?.rowName?.(row) ??
            readMessage(messages, "grid.rowNameFallback", "item without a reference")
          }
          {...(requestConfirm ? { requestConfirm } : {})}
        />
      </div>
    );
  }

  // Format rules only: the text is written by the row like any host cell.
  return <div {...common} data-bmesh-host-text="styled" />;
};

export const CustomCell = /*#__PURE__*/ memo(
  /*#__PURE__*/ Object.assign(CustomCellImpl, { displayName: "CustomCell" }),
) as typeof CustomCellImpl;
