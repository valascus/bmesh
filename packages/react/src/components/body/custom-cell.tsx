import { memo, useCallback, useReducer, useSyncExternalStore } from "react";
import type { CSSProperties, PointerEvent, ReactNode } from "react";
import type {
  ActionsColumnDef,
  BMeshMessages,
  CellFormatConfig,
  CellRef,
  CustomColumnDef,
  GridApi,
  NormalizedColumn,
  RowAction,
  TreeInfo,
} from "@bmesh/core";
import { gridOptionsOf } from "../../hooks/grid-options";
import { readMessage } from "../../i18n/read-message";
import { handleCellContextMenu } from "../../interactions/context-menu-events";
import type { GridInteractionHandlers } from "../../interactions/use-grid-interactions";
import { useCellFormatComposer } from "../../rendering/use-cell-format-composer";
import { isTruncateColumn } from "../../interactions/truncation-tooltip";
import { gridSourceOf } from "../../store/grid-source";
import type { BMeshSlots, RenderContext } from "../../types/bmesh-props";
import type { CustomRendererRegistry, ReactColumnOverlay } from "../../types/react-column-overlay";
import { ActionsCell } from "../actions-cell";
import { renderChevron } from "./child-rows";

export { FLASH_DURATION_MS } from "../../rendering/use-cell-format-composer";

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

const portalAttrsByGrid = new WeakMap<GridInteractionHandlers, object>();

/** The handlers of every component cell of a grid: the cell an event is for is read off its element. */
const portalInteractionAttrs = <TRow,>(
  api: GridApi<TRow>,
  interactions: GridInteractionHandlers,
): object => {
  let attrs = portalAttrsByGrid.get(interactions);
  if (attrs === undefined) {
    const forCell =
      (handle: (cell: CellRef, event: PointerEvent<HTMLElement>) => void) =>
      (event: PointerEvent<HTMLElement>): void => {
        if (!isPortalEvent(event)) return;
        const cell = event.currentTarget;
        const row = cell.closest("[data-bmesh-row-id]")!;
        handle(
          {
            rowId: row.getAttribute("data-bmesh-row-id")!,
            columnId: cell.getAttribute("data-bmesh-column-id")!,
          },
          event,
        );
      };
    attrs = {
      onPointerDown: forCell(interactions.onCellPointerDown),
      onPointerMove: forCell(interactions.onCellPointerMove),
      onPointerUp: forCell(interactions.onCellPointerUp),
      onPointerCancel: forCell(interactions.onCellPointerCancel),
      onContextMenu: forCell(({ rowId, columnId }, event) =>
        handleCellContextMenu(api, rowId, columnId, event),
      ),
    };
    portalAttrsByGrid.set(interactions, attrs);
  }
  return attrs;
};

const bump = (version: number): number => version + 1;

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
  /** Set on the cell of the chevrons: a parent, a line, or a row without lines. */
  tree?: TreeInfo | "line" | "none" | undefined;
}

/** The text of a chevron cell: the row writes it, beside the chevron that React owns. */
export const treeText = <TRow,>(column: NormalizedColumn<TRow>): ReactNode => (
  <span
    className="bmesh-tree-text"
    data-bmesh-text-of={column.id}
    data-bmesh-truncate={isTruncateColumn(column) ? "" : undefined}
    data-bmesh-host-text="styled"
  />
);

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
  tree,
}: CustomCellProps<TRow>) => {
  const overlay = overlayOf(column);
  const subtype = subtypeOf(column);
  const Registered = subtype ? registry[subtype] : undefined;
  const rowActions = actionsOf(column);
  const hasRenderer = overlay?.renderCell != null || Registered != null;
  const isLive = hasRenderer || rowActions !== undefined;
  const row = isLive ? (api.getRow(rowId) as TRow) : undefined;
  const [, tick] = useReducer(bump, 0);
  const composer = useCellFormatComposer<TRow>({
    api,
    rowId,
    columnId: column.id,
    locale,
    messages,
    config: cellConfigOf(overlay),
    row,
    shape: `${isLive}${tree === undefined}`,
    // An app renderer renders again on each patch of its row, and its cell flashes (Phase 13).
    tick: isLive ? tick : undefined,
  });
  const flags = useCellFlags(api, rowId, column.id, ariaColIndex - 1);
  const isFocused = (flags & 1) !== 0;
  const isRowSelected = (flags & 2) !== 0;
  const isInRangeSelection = (flags & 4) !== 0;
  const portalAttrs = isLive ? portalInteractionAttrs(api, interactions) : undefined;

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
    className: tree === undefined ? "bmesh-cell" : "bmesh-cell bmesh-tree-cell",
    style,
    "data-bmesh-column-id": column.id,
    "data-bmesh-column-type": columnTypeOf(column),
    ...(isTruncateColumn(column) ? { "data-bmesh-truncate": "" } : {}),
    ...portalAttrs,
  } as const;

  /** The chevron sits inside the gridcell (§8.20), before what the cell shows. */
  const withChevron = (content: ReactNode): ReactNode =>
    tree === undefined ? (
      content
    ) : (
      <>
        {renderChevron({
          api,
          rowId,
          tree: tree === "none" ? undefined : tree,
          locale,
          messages,
        })}
        <div className="bmesh-tree-content">{content}</div>
      </>
    );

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
    const input = { value, row: row as TRow, rowId, column, ctx };
    return (
      <div {...common}>
        {withChevron(
          overlay?.renderCell ? overlay.renderCell(input) : Registered && <Registered {...input} />,
        )}
      </div>
    );
  }

  if (rowActions) {
    return (
      <div {...common}>
        <ActionsCell
          api={api}
          row={row as TRow}
          rowId={rowId}
          actions={rowActions}
          displayMax={actionsDisplayMax ?? DEFAULT_ACTIONS_DISPLAY_MAX}
          rowName={
            gridOptionsOf(api)
              .get("interaction")
              ?.rowName?.(row as TRow) ??
            readMessage(messages, "grid.rowNameFallback", "item without a reference")
          }
          {...(requestConfirm ? { requestConfirm } : {})}
        />
      </div>
    );
  }

  // Format rules only: the text is written by the row like any host cell. Another key than the cells
  // above: what they show is React's, so the element is never shared (see `WRITTEN` in row-cells.tsx).
  return tree === undefined ? (
    <div key="text" {...common} data-bmesh-host-text="styled" />
  ) : (
    <div key="tree-text" {...common}>
      {renderChevron({ api, rowId, tree: tree === "none" ? undefined : tree, locale, messages })}
      {treeText(column)}
    </div>
  );
};

export const CustomCell = /*#__PURE__*/ memo(
  /*#__PURE__*/ Object.assign(CustomCellImpl, { displayName: "CustomCell" }),
) as typeof CustomCellImpl;
