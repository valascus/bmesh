import type { CSSProperties, ReactNode } from "react";
import { isFieldBackedColumn, type GridApi, type NormalizedColumn } from "@bmesh/core";
import { createStyleComposer, type StyleComposer } from "../../rendering/style-composer";
import { columnTypeOf } from "../../columns/column-facts";
import { isTruncateColumn } from "../../interactions/truncation-tooltip";
import { ROW_CLIP_ATTR, setAttr } from "../../rendering/row-composer";
import { FITS_ATTR, fitKeyOf, type CellFit } from "../../rendering/cell-fit";
import type { BodyContextValue } from "./virtual-row";
import { CustomCell, FLASH_DURATION_MS, isComponentColumn, treeText } from "./custom-cell";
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
 * One owner per element (DV-04-45): what is inside an element is React's, or the row writer's, for as
 * long as it lives. A cell that changes hands gets a new element, so its React key names the owner:
 * the column id alone is React's, with this prefix the writer's.
 */
const WRITTEN = "text:";

/** React draws the component cells and the cell of the chevron; the row draws the others. */
const isReactCell = <TRow,>(ctx: BodyContextValue<TRow>, column: NormalizedColumn<TRow>): boolean =>
  column.id === ctx.treeColumnId || isComponentColumn(column, ctx.registry);

/**
 * Renders the cells of a pane that has component cells (`CustomCell`: app renderers, actions,
 * format rules). In the main pane that is all: the row clones the text cells between them, see
 * {@link stripTemplateOf}. A pinned pane is a flex row, where a cell that came later would move the
 * others under the layout effects of app renderers: React renders its text cells too, as HOST
 * ELEMENTS without children whose text the row writes. A pinned pane of text cells only is cloned.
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
    if (pane === "main" && !isReactCell(ctx, column)) return null;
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
          tree={isTreeCell ? (tree ?? "none") : undefined}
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
    if (isTreeCell) {
      // The row writes the text into the inner element, beside the chevron.
      return (
        <div
          key={`${WRITTEN}tree:${column.id}`}
          role="gridcell"
          aria-colindex={ariaColIndex}
          className="bmesh-cell bmesh-tree-cell"
          style={style}
          data-bmesh-column-id={column.id}
          data-bmesh-column-type={type}
        >
          {renderChevron({
            api: ctx.api,
            rowId,
            tree: tree ?? "none",
            locale: ctx.locale,
            messages: ctx.messages,
          })}
          {treeText(column)}
        </div>
      );
    }
    return (
      <div
        key={WRITTEN + column.id}
        className="bmesh-cell"
        style={style}
        {...hostCellAttrs(column, ariaColIndex)}
      />
    );
  });
};

/**
 * The text cells of a pane for one column slice. Every row clones them: a commit that mounts many
 * rows (a sort, a group that opens) builds no text cell attribute by attribute, and React neither
 * creates nor deletes a fiber for it (PF-VS sort, PF-GROUP). Rows stay keyed by row id; a cell
 * element never moves between rows.
 */
export interface StripTemplate {
  readonly cells: DocumentFragment;
  /** The columns of `cells`. The others of `columnIds` are component cells, which React owns. */
  readonly textIds: ReadonlySet<string>;
  readonly columnIds: readonly string[];
  /** Same object: same column offsets and widths, so cells already placed need no new geometry. */
  readonly geometry: object;
}

/** The main columns of `window`, and the index of the first one. */
export const mainSliceOf = <TRow,>(
  { main, mainFirstIndex }: BodyContextValue<TRow>["layoutColumns"],
  [first, last]: readonly [number, number],
): readonly [columns: readonly NormalizedColumn<TRow>[], firstIndex: number] => {
  const from = Math.max(first, mainFirstIndex);
  return [main.slice(from - mainFirstIndex, last - mainFirstIndex + 1), from];
};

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
    const textIds = new Set<string>();
    columns.forEach((column, index) => {
      if (isReactCell(ctx, column)) return;
      textIds.add(column.id);
      const cell = document.createElement("div");
      cell.className = "bmesh-cell";
      for (const [name, value] of Object.entries(hostCellAttrs(column, first + index))) {
        if (value !== undefined) cell.setAttribute(name, String(value));
      }
      for (const [name, value] of Object.entries(cellStyleOf(ctx, pane, column.id))) {
        if (value !== undefined) cell.style[name as "inlineSize"] = `${value}px`;
      }
      // Most text fits: start from the usual answer. Every cell is still decided for its own text.
      const width = ctx.widths[column.id];
      if (ctx.fit.fits(fitKeyOf(column.id, pane), "", width, height, cell, true)) {
        cell.setAttribute(FITS_ATTR, "");
      }
      cell.append(document.createTextNode(""));
      cells.append(cell);
    });
    const columnIds = columns.map((column) => column.id);
    template = { cells, textIds, columnIds, geometry: ctx.templates };
    ctx.templates.set(key, template);
  }
  return template;
};

/**
 * The templates of a row that shows `window` of the main columns. A pinned pane with component cells has
 * none: React owns its cells.
 */
export const rowTemplatesOf = <TRow,>(
  ctx: BodyContextValue<TRow>,
  window: readonly [number, number],
  height: number,
): Readonly<Record<Pane, StripTemplate | undefined>> => {
  const { layoutColumns, textPanes } = ctx;
  const { start, end } = layoutColumns;
  const [main, first] = mainSliceOf(layoutColumns, window);
  return {
    start: textPanes.start ? stripTemplateOf(ctx, "start", start, first, height) : undefined,
    main: stripTemplateOf(ctx, "main", main, first, height),
    end: textPanes.end ? stripTemplateOf(ctx, "end", end, first, height) : undefined,
  };
};

/** A pane of a row: with a template the writer owns its text cells, without one React does. */
export interface RowPane {
  readonly side?: Pane;
  readonly element: Element;
  readonly template?: StripTemplate | undefined;
}

const COLUMN_ID = "data-bmesh-column-id";
/** The text element inside a chevron cell: it carries no column id, which marks the cell itself. */
const TEXT_OF = "data-bmesh-text-of";
/**
 * The element of a React cell whose text the row writes, if any: the cell itself, the cell in a
 * positioner (format rules), or the text beside a chevron in either.
 */
const rowTextIn = (cell: Element): HTMLElement | null => {
  let text: Element | null = cell;
  for (let i = 0; i < 3 && text !== null; i += 1) {
    if (text.hasAttribute(HOST_TEXT_ATTR)) return text as HTMLElement;
    text = text.lastElementChild;
  }
  return null;
};
const textColumnOf = (text: Element): string =>
  (text.getAttribute(COLUMN_ID) ?? text.getAttribute(TEXT_OF))!;
const GEOMETRY_ATTRS = ["aria-colindex", "data-bmesh-column-type", "data-bmesh-truncate"];

/**
 * Makes `strip` show the template's columns and visits every cell. A cell that stays keeps its
 * element and, when only the window or a width changed, its place, so DOM focus inside it survives
 * (INV-12). New cells are visited (text, attributes) before they enter the document, and enter it
 * one run at a time: the column fill during a vertical scroll is one short commit.
 *
 * React creates, orders and removes the component cells and knows no other: one it adds lands
 * before its next component cell, or last. That is never too early, so walking the columns moves
 * the new one back into its place and leaves the cells that stay alone.
 */
const placeCells = (
  strip: Element,
  { cells, textIds, columnIds, geometry }: StripTemplate,
  previous: StripTemplate | undefined,
  visit: (columnId: string, cell: HTMLElement) => void,
): void => {
  const kept = new Map<string, HTMLElement>();
  const components: HTMLElement[] = [];
  for (const cell of [...strip.children] as HTMLElement[]) {
    const id = cell.getAttribute(COLUMN_ID)!;
    if (cell.getAttribute(HOST_TEXT_ATTR) !== "") components.push(cell);
    else if (textIds.has(id)) kept.set(id, cell);
    else cell.remove();
  }
  let at = strip.firstElementChild;
  let run: Node[] = [];
  const flush = (): void => {
    if (at === null) strip.append(...run);
    else if (run.length > 0) at.before(...run);
    run = [];
  };
  // A new row clones the whole strip at once.
  const isNew = kept.size === 0;
  const sources = isNew ? (cells.cloneNode(true) as DocumentFragment) : cells;
  let source = sources.firstElementChild as HTMLElement | null;
  let component = 0;
  for (const id of columnIds) {
    const isText = textIds.has(id);
    const stays = isText ? kept.get(id) : components[component++];
    if (stays !== undefined) {
      if (isText && previous?.geometry !== geometry) {
        for (const name of GEOMETRY_ATTRS) {
          setAttr(stays, name, source!.getAttribute(name) ?? undefined);
        }
        stays.style.insetInlineStart = source!.style.insetInlineStart;
        stays.style.inlineSize = source!.style.inlineSize;
      }
      flush();
      // An app renderer that was here does not move (focus, frames): the text cells do.
      if (!isText && previous?.columnIds.includes(id)) at = stays;
      if (stays === at) at = at.nextElementSibling;
      else strip.insertBefore(stays, at);
    }
    if (isText) {
      const cell = stays ?? (isNew ? source! : (source!.cloneNode(true) as HTMLElement));
      if (stays === undefined) run.push(cell);
      visit(id, cell);
      source = source!.nextElementSibling as HTMLElement | null;
    } else {
      const text = stays === undefined ? null : rowTextIn(stays);
      if (text !== null) visit(id, text);
    }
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
  /**
   * Re-formats every host cell (a row patch or a locale change), or after a cell patch those that a
   * new value of `field` can change, and flashes changed ones.
   */
  update(field?: string): void;
  dispose(): void;
}

/** May a new value of `field` change the text of this column? A function of the app reads any field. */
const showsField = <TRow,>(column: NormalizedColumn<TRow>, field: string): boolean =>
  column.id === field ||
  column.kind === "view-only" ||
  !isFieldBackedColumn(column.column) ||
  column.column.field === field ||
  column.overlay?.formatValue !== undefined;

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
      cell.element,
    );
    // An unknown column: `settle` reads it and asks for the answer again.
    if (fits === undefined || fits === cell.fits) return;
    cell.fits = fits;
    cell.element.toggleAttribute(FITS_ATTR, fits);
  };
  const unregister = fit?.register(() => {
    if (row.classList.contains("bmesh-row-selected")) {
      row.toggleAttribute(ROW_CLIP_ATTR, fit.clipsSelection());
    }
    for (const [columnId, cell] of cells) decide(columnId, cell);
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
          placeCells(pane, template, placed.get(pane), visit);
          placed.set(pane, template);
          continue;
        }
        for (const element of pane.children) {
          const text = rowTextIn(element);
          if (text !== null) visit(textColumnOf(text), text);
        }
      }
      for (const [columnId, cell] of cells) {
        if (next.get(columnId) !== cell) cell.composer?.clearFlash();
      }
      cells = next;
    },
    update(field) {
      if (field === undefined) {
        for (const [columnId, cell] of cells) write(columnId, cell, true);
        return;
      }
      for (const column of api.getNormalizedColumns()) {
        const cell = cells.get(column.id);
        if (cell && showsField(column, field)) write(column.id, cell, true);
      }
    },
    dispose() {
      unregister?.();
      for (const cell of cells.values()) cell.composer?.recycle();
      cells = new Map();
    },
  };
};
