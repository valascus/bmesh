import type { CSSProperties, ReactNode } from "react";
import type { GridApi, NormalizedColumn } from "@bmesh/core";
import { createStyleComposer, type StyleComposer } from "../../rendering/style-composer";
import { isTruncateColumn } from "../../interactions/truncation-tooltip";
import { FITS_ATTR, type CellFit } from "../../rendering/cell-fit";
import type { BodyContextValue } from "./virtual-row";
import { columnTypeOf, CustomCell, FLASH_DURATION_MS, isComponentColumn } from "./custom-cell";
import { renderChevron } from "./child-rows";
import type { TreeInfo } from "@bmesh/core";

export { FLASH_DURATION_MS } from "./custom-cell";

/**
 * Marks a host cell whose text the row writes (default cells and format-rule cells). The value
 * `"styled"` (format rules) keeps the cell's overflow clip: its classes can change its font.
 */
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
  /** Set on a parent row; `"line"` on a child row. */
  tree?: TreeInfo | "line",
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
        ? // `position: absolute; block-size: 100%` come from styles.css (`.bmesh-row-inner > *`).
          { insetInlineStart: ctx.offsets[column.id] ?? 0, inlineSize: ctx.widths[column.id] }
        : // Pinned panes are flex rows: each cell carries its column width, like the header's.
          { inlineSize: ctx.widths[column.id] };
    const type = columnTypeOf(column);
    // A child row has no checkbox and no actions.
    if (tree === "line" && (type === "selection" || type === "actions")) {
      return (
        <div
          key={column.id}
          role="gridcell"
          aria-colindex={ariaColIndex}
          className="bmesh-cell"
          style={style}
          data-bmesh-column-id={column.id}
        />
      );
    }
    const isTreeCell = column.id === ctx.treeColumnId;
    const chevron = isTreeCell
      ? renderChevron({
          api: ctx.api,
          rowId,
          tree,
          locale: ctx.locale,
          messages: ctx.messages,
        })
      : null;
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
      return pane === "main" || isTreeCell ? (
        <div
          key={column.id}
          className={isTreeCell ? "bmesh-cell-positioner bmesh-tree-cell" : "bmesh-cell-positioner"}
          style={style}
        >
          {chevron}
          {cell}
        </div>
      ) : (
        cell
      );
    }
    if (isTreeCell) {
      // The row writes the text into the inner element, beside the chevron.
      return (
        <div
          key={column.id}
          role="gridcell"
          aria-colindex={ariaColIndex}
          className="bmesh-cell bmesh-tree-cell"
          style={style}
          data-bmesh-column-id={column.id}
          data-bmesh-column-type={type}
        >
          {chevron}
          <span
            className="bmesh-tree-text"
            data-bmesh-text-of={column.id}
            data-bmesh-truncate={isTruncateColumn(column) ? "" : undefined}
            data-bmesh-host-text="styled"
          />
        </div>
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
        data-bmesh-column-type={type}
        data-bmesh-truncate={isTruncateColumn(column) ? "" : undefined}
        data-bmesh-host-text=""
      />
    );
  });
};

interface HostCell {
  readonly element: HTMLElement;
  readonly text: Text;
  /** False when the cell always keeps its clip (format rules). */
  readonly fittable: boolean;
  fits: boolean;
  composer: StyleComposer | undefined;
  lastChange: unknown;
}

/** Column widths and row height the cells render with (the fit decision reads no layout). */
export interface HostCellGeometry {
  readonly widths: Readonly<Record<string, number>>;
  readonly height: number;
}

/**
 * The text writer of one row: one Text node per host cell, keyed by column id, patched from ONE
 * row subscription (`api.subscribeRow`). Cells React (re)creates are picked up by `sync()`.
 */
export interface HostCellWriter {
  /** Re-scans the row's host cells (after a render) and fills new ones. */
  sync(geometry?: HostCellGeometry): void;
  /** Re-formats every host cell (a row patch or a locale change) and flashes changed ones. */
  update(): void;
  dispose(): void;
}

export const createHostCellWriter = <TRow,>(
  api: GridApi<TRow>,
  rowId: string,
  row: HTMLElement,
  fit?: CellFit,
): HostCellWriter => {
  let cells = new Map<string, HostCell>();
  let geometry: HostCellGeometry | undefined;

  const decide = (columnId: string, cell: HostCell): void => {
    if (fit === undefined || geometry === undefined || !cell.fittable) return;
    const fits = fit.fits(
      columnId,
      cell.text.nodeValue ?? "",
      geometry.widths[columnId],
      geometry.height,
    );
    if (fits === cell.fits) return;
    cell.fits = fits;
    if (fits) cell.element.setAttribute(FITS_ATTR, "");
    else cell.element.removeAttribute(FITS_ATTR);
  };
  const unregister = fit?.register({
    sample() {
      for (const [columnId, cell] of cells) if (cell.fittable) fit.sample(columnId, cell.element);
    },
    refit() {
      for (const [columnId, cell] of cells) decide(columnId, cell);
    },
  });

  const write = (columnId: string, cell: HostCell, flash: boolean): void => {
    const next = api.getFormattedCellValue(rowId, columnId);
    if (cell.text.nodeValue !== next) {
      cell.text.nodeValue = next;
      decide(columnId, cell);
    }
    const change = api.getLastChange(rowId, columnId);
    if (flash && change !== undefined && change !== cell.lastChange) {
      cell.composer ??= createStyleComposer(cell.element);
      cell.composer.flash(change.direction, FLASH_DURATION_MS);
    }
    cell.lastChange = change;
  };

  return {
    sync(nextGeometry) {
      const moved =
        nextGeometry !== undefined &&
        (geometry?.widths !== nextGeometry.widths || geometry.height !== nextGeometry.height);
      if (nextGeometry !== undefined) geometry = nextGeometry;
      const next = new Map<string, HostCell>();
      const nested = row.querySelector("[data-bmesh-row-id]") !== null;
      for (const element of row.querySelectorAll<HTMLElement>(`[${HOST_TEXT_ATTR}]`)) {
        if (nested && element.closest("[data-bmesh-row-id]") !== row) continue;
        const columnId =
          element.getAttribute("data-bmesh-column-id") ??
          element.getAttribute("data-bmesh-text-of");
        if (columnId === null) continue;
        const existing = cells.get(columnId);
        if (existing !== undefined && existing.element === element) {
          next.set(columnId, existing);
          if (moved) decide(columnId, existing);
          continue;
        }
        existing?.composer?.clearFlash();
        const text = document.createTextNode("");
        if (element.firstChild !== null) element.textContent = "";
        element.append(text);
        const cell: HostCell = {
          element,
          text,
          fittable: element.getAttribute(HOST_TEXT_ATTR) === "",
          fits: element.hasAttribute(FITS_ATTR),
          composer: undefined,
          lastChange: undefined,
        };
        next.set(columnId, cell);
        write(columnId, cell, false);
        if (text.nodeValue === "") decide(columnId, cell);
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
      unregister?.();
      for (const cell of cells.values()) cell.composer?.recycle();
      cells = new Map();
    },
  };
};
