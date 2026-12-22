import type { CSSProperties, ReactNode } from "react";
import type { GridApi, NormalizedColumn } from "@bmesh/core";
import { createStyleComposer, type StyleComposer } from "../../rendering/style-composer";
import { isTruncateColumn } from "../../interactions/truncation-tooltip";
import { ROW_CLIP_ATTR } from "../../rendering/row-composer";
import { FITS_ATTR, fitKeyOf, type CellFit } from "../../rendering/cell-fit";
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

type Pane = "start" | "main" | "end";

const ariaColIndexOf = <TRow,>(
  { layoutColumns }: BodyContextValue<TRow>,
  pane: Pane,
  mainFirstIndex: number,
): number =>
  pane === "start"
    ? 1
    : layoutColumns.start.length +
      (pane === "main" ? mainFirstIndex : layoutColumns.totalMainCount) +
      1;

/** Pinned panes are flex rows (width only); `position` and `block-size` come from styles.css. */
const cellStyleOf = <TRow,>(ctx: BodyContextValue<TRow>, pane: Pane, id: string): CSSProperties =>
  pane === "main"
    ? { insetInlineStart: ctx.offsets[id] ?? 0, inlineSize: ctx.widths[id] }
    : { inlineSize: ctx.widths[id] };

const hostCellAttrs = <TRow,>(column: NormalizedColumn<TRow>, ariaColIndex: number) => ({
  role: "gridcell",
  "aria-colindex": ariaColIndex,
  "data-bmesh-column-id": column.id,
  "data-bmesh-column-type": columnTypeOf(column),
  "data-bmesh-truncate": isTruncateColumn(column) ? "" : undefined,
  [HOST_TEXT_ATTR]: "",
});

/**
 * Renders the cells of a pane that has component cells (`CustomCell`: app renderers, actions,
 * format rules). Its default text cells are HOST ELEMENTS without children: the row writes their
 * text imperatively. A pane of text cells only does not come here, see {@link stripTemplateOf}.
 */
export const renderPaneCells = <TRow,>(
  ctx: BodyContextValue<TRow>,
  rowId: string,
  pane: Pane,
  columns: readonly NormalizedColumn<TRow>[],
  mainFirstIndex: number = ctx.layoutColumns.mainFirstIndex,
  /** Set on a parent row; `"line"` on a child row. */
  tree?: TreeInfo | "line",
): ReactNode[] => {
  const first = ariaColIndexOf(ctx, pane, mainFirstIndex);
  return columns.map((column, index) => {
    const ariaColIndex = first + index;
    const style = cellStyleOf(ctx, pane, column.id);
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
        className="bmesh-cell"
        style={style}
        {...hostCellAttrs(column, ariaColIndex)}
      />
    );
  });
};

/**
 * The cells of one all-text pane for one column slice. Every row clones it: replacing all rows (a
 * sort) builds no cell attribute by attribute, and React neither creates nor deletes a fiber per
 * cell (PF-VS sort). Rows stay keyed by row id; a cell element never moves between rows.
 */
export interface StripTemplate {
  readonly cells: DocumentFragment;
  readonly columnIds: readonly string[];
  /** Same object: same column offsets and widths, so cells already placed need no new geometry. */
  readonly geometry: object;
}

/** The shared template of a pane slice (one per body context: layout, widths, window). */
export const stripTemplateOf = <TRow,>(
  ctx: BodyContextValue<TRow>,
  pane: Pane,
  columns: readonly NormalizedColumn<TRow>[],
  mainFirstIndex: number,
  height: number,
): StripTemplate => {
  const key = `${pane}${mainFirstIndex}:${columns.length}`;
  let template = ctx.templates.get(key);
  if (template === undefined) {
    const first = ariaColIndexOf(ctx, pane, mainFirstIndex);
    const cells = document.createDocumentFragment();
    columns.forEach((column, index) => {
      const cell = document.createElement("div");
      cell.className = "bmesh-cell";
      for (const [name, value] of Object.entries(hostCellAttrs(column, first + index))) {
        if (value !== undefined) cell.setAttribute(name, String(value));
      }
      for (const [name, value] of Object.entries(cellStyleOf(ctx, pane, column.id))) {
        if (value !== undefined) cell.style[name as "inlineSize"] = `${value}px`;
      }
      // Most text fits: start from the usual answer. Every cell is still decided for its own text.
      if (ctx.fit.fits(fitKeyOf(column.id, pane), "", ctx.widths[column.id], height)) {
        cell.setAttribute(FITS_ATTR, "");
      }
      cell.append(document.createTextNode(""));
      cells.append(cell);
    });
    template = { cells, columnIds: columns.map((column) => column.id), geometry: ctx.templates };
    ctx.templates.set(key, template);
  }
  return template;
};

/** A pane of a row: with a template the writer owns its cells, without one React does. */
export interface RowPane {
  readonly side?: Pane;
  readonly element: Element;
  readonly template?: StripTemplate | undefined;
}

const COLUMN_ID = "data-bmesh-column-id";
/** The text element inside a chevron cell: it carries no column id, which marks the cell itself. */
const TEXT_OF = "data-bmesh-text-of";
const GEOMETRY_ATTRS = ["aria-colindex", "data-bmesh-column-type", "data-bmesh-truncate"];

/**
 * Makes `strip` show the template's columns and visits every cell. A cell that stays keeps its
 * element and, when only the window or a width changed, its place, so DOM focus inside it survives
 * (INV-12). New cells are visited (text, attributes) before they enter the document, and enter it
 * one run at a time: the column fill during a vertical scroll is one short commit.
 */
const placeCells = (
  strip: Element,
  { cells, columnIds, geometry }: StripTemplate,
  previous: StripTemplate | undefined,
  visit: (columnId: string, cell: HTMLElement) => void,
): void => {
  const kept = new Map<string, HTMLElement>();
  for (const cell of [...strip.children] as HTMLElement[]) {
    const id = cell.getAttribute(COLUMN_ID)!;
    if (columnIds.includes(id)) kept.set(id, cell);
    else cell.remove();
  }
  let at = strip.firstElementChild;
  let run: Node[] = [];
  const flush = (): void => {
    const detached = document.createDocumentFragment();
    detached.append(...run);
    strip.insertBefore(detached, at);
    run = [];
  };
  // A new row clones the whole strip at once.
  const isNew = kept.size === 0;
  const sources = isNew ? (cells.cloneNode(true) as DocumentFragment) : cells;
  let source = sources.firstElementChild as HTMLElement | null;
  for (const id of columnIds) {
    const cell = kept.get(id) ?? (isNew ? source! : (source!.cloneNode(true) as HTMLElement));
    if (!kept.has(id)) run.push(cell);
    else {
      if (previous?.geometry !== geometry) {
        for (const name of GEOMETRY_ATTRS) {
          const value = source!.getAttribute(name);
          if (value === null) cell.removeAttribute(name);
          else if (cell.getAttribute(name) !== value) cell.setAttribute(name, value);
        }
        cell.style.insetInlineStart = source!.style.insetInlineStart;
        cell.style.inlineSize = source!.style.inlineSize;
      }
      flush();
      if (cell === at) at = at.nextElementSibling;
      else strip.insertBefore(cell, at);
    }
    visit(id, cell);
    source = source!.nextElementSibling as HTMLElement | null;
  }
  flush();
};

interface HostCell {
  readonly element: HTMLElement;
  readonly text: Text;
  /** Undefined when the cell always keeps its clip (format rules). */
  readonly fitKey: string | undefined;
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
  /** Places the cells of the panes it owns, re-scans the others (after a render), fills new cells. */
  sync(geometry?: HostCellGeometry, panes?: readonly RowPane[]): void;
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
  const placed = new Map<Element, StripTemplate>();

  const decide = (columnId: string, cell: HostCell): void => {
    if (fit === undefined || geometry === undefined || cell.fitKey === undefined) return;
    const fits = fit.fits(
      cell.fitKey,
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
      for (const { fitKey, element } of cells.values()) {
        if (fitKey !== undefined) fit.sample(fitKey, element);
      }
    },
    refit() {
      if (row.classList.contains("bmesh-row-selected")) {
        row.toggleAttribute(ROW_CLIP_ATTR, fit.clipsSelection());
      }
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
    sync(nextGeometry, panes: readonly RowPane[] = [{ element: row }]) {
      const moved =
        nextGeometry !== undefined &&
        (geometry?.widths !== nextGeometry.widths || geometry.height !== nextGeometry.height);
      if (nextGeometry !== undefined) geometry = nextGeometry;
      const next = new Map<string, HostCell>();
      let side: Pane | undefined;
      const visit = (columnId: string, element: HTMLElement): void => {
        const existing = cells.get(columnId);
        if (existing !== undefined && existing.element === element) {
          next.set(columnId, existing);
          if (moved) decide(columnId, existing);
          return;
        }
        existing?.composer?.clearFlash();
        let text = element.firstChild as Text | null;
        // 3: a text node, the one a cloned cell starts with.
        if (text?.nodeType !== 3) {
          text = document.createTextNode("");
          element.replaceChildren(text);
        }
        const cell: HostCell = {
          element,
          text,
          fitKey:
            element.getAttribute(HOST_TEXT_ATTR) === "" ? fitKeyOf(columnId, side) : undefined,
          fits: element.hasAttribute(FITS_ATTR),
          composer: undefined,
          lastChange: undefined,
        };
        next.set(columnId, cell);
        write(columnId, cell, false);
        if (text.nodeValue === "") decide(columnId, cell);
      };
      for (const { side: paneSide, element: pane, template } of panes) {
        side = paneSide;
        if (template !== undefined) {
          const previous = placed.get(pane);
          if (previous !== template) placeCells(pane, template, previous, visit);
          else {
            let cell = pane.firstElementChild;
            for (const columnId of template.columnIds) {
              visit(columnId, cell as HTMLElement);
              cell = cell!.nextElementSibling;
            }
          }
          placed.set(pane, template);
          continue;
        }
        const nested = pane.querySelector("[data-bmesh-row-id]") !== null;
        for (const element of pane.querySelectorAll<HTMLElement>(`[${HOST_TEXT_ATTR}]`)) {
          if (nested && element.closest("[data-bmesh-row-id]") !== row) continue;
          const columnId = element.getAttribute(COLUMN_ID) ?? element.getAttribute(TEXT_OF);
          if (columnId !== null) visit(columnId, element);
        }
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
