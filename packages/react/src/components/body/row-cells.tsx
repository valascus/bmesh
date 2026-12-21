import type { CSSProperties, ReactNode } from "react";
import type { GridApi, NormalizedColumn } from "@bmesh/core";
import { createStyleComposer, type StyleComposer } from "../../rendering/style-composer";
import { isTruncateColumn } from "../../interactions/truncation-tooltip";
import type { BodyContextValue } from "./virtual-row";
import { columnTypeOf, CustomCell, FLASH_DURATION_MS, isComponentColumn } from "./custom-cell";

export { FLASH_DURATION_MS } from "./custom-cell";

/** Marks a host cell whose text the row writes (default cells and format-rule cells). */
export const HOST_TEXT_ATTR = "data-bmesh-host-text";

/**
 * Renders the cells of one pane of a row. Default text cells are HOST ELEMENTS (no component, no
 * children): the row writes their text imperatively (`writeHostCells`). Only app renderers,
 * actions and format-rule cells are components (`CustomCell`).
 */
export const renderPaneCells = <TRow,>(
  ctx: BodyContextValue<TRow>,
  rowId: string,
  pane: "start" | "main" | "end",
  columns: readonly NormalizedColumn<TRow>[],
  mainFirstIndex: number = ctx.layoutColumns.mainFirstIndex,
): ReactNode[] => {
  const { layoutColumns } = ctx;
  const startCount = layoutColumns.start.length;
  return columns.map((column, index) => {
    const ariaColIndex =
      pane === "start"
        ? index + 1
        : pane === "main"
          ? startCount + mainFirstIndex + index + 1
          : startCount + layoutColumns.totalMainCount + index + 1;
    const style: CSSProperties | undefined =
      pane === "main"
        ? {
            position: "absolute",
            insetInlineStart: ctx.offsets[column.id] ?? 0,
            inlineSize: ctx.widths[column.id],
            blockSize: "100%",
          }
        : // Pinned panes are flex rows: each cell carries its column width, like the header's.
          { inlineSize: ctx.widths[column.id] };
    if (isComponentColumn(column, ctx.registry)) {
      const cell = (
        <CustomCell
          key={column.id}
          api={ctx.api}
          rowId={rowId}
          column={column}
          ariaColIndex={ariaColIndex}
          left={undefined}
          width={pane === "main" ? undefined : ctx.widths[column.id]}
          interactions={ctx.interactions}
          registry={ctx.registry}
          locale={ctx.locale}
          messages={ctx.messages}
          actionsDisplayMax={ctx.actionsDisplayMax}
          requestConfirm={ctx.requestConfirm}
        />
      );
      // Component cells keep a positioner in the main pane, so a column move/resize re-positions
      // them without re-rendering the app renderer. Host cells are positioned directly.
      return pane === "main" ? (
        <div key={column.id} className="bmesh-cell-positioner" style={style}>
          {cell}
        </div>
      ) : (
        cell
      );
    }
    return (
      <div
        key={column.id}
        role="gridcell"
        aria-colindex={ariaColIndex}
        className="bmesh-cell"
        style={style}
        data-bmesh-column-id={column.id}
        data-bmesh-column-type={columnTypeOf(column)}
        data-bmesh-truncate={isTruncateColumn(column) ? "" : undefined}
        data-bmesh-host-text=""
      />
    );
  });
};

interface HostCell {
  readonly element: HTMLElement;
  readonly text: Text;
  composer: StyleComposer | undefined;
  lastChange: unknown;
}

/**
 * The text writer of one row: one Text node per host cell, keyed by column id, patched from ONE
 * row subscription (`api.subscribeRow`). Cells React (re)creates are picked up by `sync()`.
 */
export interface HostCellWriter {
  /** Re-scans the row's host cells (after a render) and fills new ones. */
  sync(): void;
  /** Re-formats every host cell (a row patch or a locale change) and flashes changed ones. */
  update(): void;
  dispose(): void;
}

export const createHostCellWriter = <TRow,>(
  api: GridApi<TRow>,
  rowId: string,
  row: HTMLElement,
): HostCellWriter => {
  let cells = new Map<string, HostCell>();

  const write = (columnId: string, cell: HostCell, flash: boolean): void => {
    const next = api.getFormattedCellValue(rowId, columnId);
    if (cell.text.nodeValue !== next) cell.text.nodeValue = next;
    const change = api.getLastChange(rowId, columnId);
    if (flash && change !== undefined && change !== cell.lastChange) {
      cell.composer ??= createStyleComposer(cell.element);
      cell.composer.flash(change.direction, FLASH_DURATION_MS);
    }
    cell.lastChange = change;
  };

  return {
    sync() {
      const next = new Map<string, HostCell>();
      for (const element of row.querySelectorAll<HTMLElement>(`[${HOST_TEXT_ATTR}]`)) {
        if (element.closest("[data-bmesh-row-id]") !== row) continue;
        const columnId = element.getAttribute("data-bmesh-column-id");
        if (columnId === null) continue;
        const existing = cells.get(columnId);
        if (existing !== undefined && existing.element === element) {
          next.set(columnId, existing);
          continue;
        }
        existing?.composer?.clearFlash();
        const text = document.createTextNode("");
        element.textContent = "";
        element.append(text);
        const cell: HostCell = { element, text, composer: undefined, lastChange: undefined };
        next.set(columnId, cell);
        write(columnId, cell, false);
      }
      for (const [columnId, cell] of cells) {
        if (next.get(columnId) !== cell) cell.composer?.clearFlash();
      }
      cells = next;
    },
    update() {
      for (const [columnId, cell] of cells) write(columnId, cell, true);
    },
    dispose() {
      for (const cell of cells.values()) cell.composer?.recycle();
      cells = new Map();
    },
  };
};
