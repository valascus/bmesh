/**
 * Row composer (phase v2-02 §3, D-5). Writes a row's interaction state to its DOM without a React
 * render: `aria-selected`, `aria-current` (open row), `aria-rowindex` (INV-18), the selected /
 * open / highlight / banded classes on the row, and the focused / selected / range classes and
 * attributes on its cells. Every class and attribute it writes is owned and cleared by `dispose`,
 * so a row element never carries another row's styling (T-RN-09).
 */
import type { RowState } from "../store/grid-source";

export interface RowAria {
  /** `aria-rowindex` (INV-18: header + drafts + keep-on-top + 1 + display index). */
  readonly rowIndex: number;
  /** Display index of the row in the data list (drives the banded parity). */
  readonly displayIndex?: number;
  readonly level?: number | undefined;
  readonly posInSet?: number | undefined;
  readonly setSize?: number | undefined;
  /** `aria-expanded` for rows that own a detail row (treegrid). */
  readonly expanded?: boolean | undefined;
}

export interface RowComposer {
  apply(s: RowState, aria: RowAria): void;
  /** Re-applies the last state to cells React (re)created since the last apply. */
  refreshCells(): void;
  dispose(): void;
}

const CELL_SELECTOR = "[data-bmesh-column-id]";

const setAttr = (element: Element, name: string, value: string | undefined): void => {
  if (value === undefined) {
    if (element.hasAttribute(name)) element.removeAttribute(name);
  } else if (element.getAttribute(name) !== value) {
    element.setAttribute(name, value);
  }
};

const toggle = (element: Element, className: string, on: boolean): void => {
  if (element.classList.contains(className) !== on) element.classList.toggle(className, on);
};

const inRange = (state: RowState, visibleIndex: number): boolean =>
  state.rangeSpans.some(([start, end]) => visibleIndex >= start && visibleIndex <= end);

/** Cells of THIS row (skips cells of a grid nested inside a cell). */
const cellsOf = (row: HTMLElement): HTMLElement[] => {
  const result: HTMLElement[] = [];
  const nested = row.querySelector("[data-bmesh-row-id]") !== null;
  for (const cell of row.querySelectorAll<HTMLElement>(CELL_SELECTOR)) {
    if (!nested || cell.closest("[data-bmesh-row-id]") === row) result.push(cell);
  }
  return result;
};

const applyCell = (cell: HTMLElement, state: RowState | undefined): void => {
  const columnId = cell.getAttribute("data-bmesh-column-id");
  const focused = state !== undefined && state.focusedColumnId === columnId;
  const selected = state?.selected ?? false;
  const colIndex = Number(cell.getAttribute("aria-colindex") ?? "0") - 1;
  const ranged = state !== undefined && state.rangeSpans.length > 0 && inRange(state, colIndex);
  toggle(cell, "bmesh-cell-focused", focused);
  toggle(cell, "bmesh-cell-selected", selected);
  toggle(cell, "bmesh-cell-range-selected", ranged);
  setAttr(cell, "aria-selected", selected || ranged ? "true" : undefined);
  // `aria-current` belongs to the open row only (§8.17); the focus controller owns `tabIndex=0`.
  setAttr(cell, "data-bmesh-focused", focused ? "true" : undefined);
  if (focused) {
    if (!cell.hasAttribute("tabindex")) cell.tabIndex = -1;
  } else if (cell.tabIndex === 0 && cell.ownerDocument.activeElement !== cell) {
    cell.tabIndex = -1;
  }
};

/** Nothing a cell shows: freshly created cells already match it. */
const isPlain = (state: RowState): boolean =>
  !state.selected && state.focusedColumnId === undefined && state.rangeSpans.length === 0;

const cellsDiffer = (a: RowState, b: RowState): boolean =>
  a.selected !== b.selected ||
  a.focusedColumnId !== b.focusedColumnId ||
  a.rangeSpans !== b.rangeSpans;

/** On a selected row whose cells keep their overflow clip (`CellFit.clipsSelection`). */
export const ROW_CLIP_ATTR = "data-bmesh-row-clip";

export const createRowComposer = (
  row: HTMLElement,
  clipsSelection: () => boolean = () => true,
): RowComposer => {
  let state: RowState | undefined;
  let ownedHighlights: readonly string[] = [];

  const apply = (next: RowState, aria: RowAria): void => {
    const previous = state;
    state = next;
    // Row.
    toggle(row, "bmesh-row-selected", next.selected);
    setAttr(row, ROW_CLIP_ATTR, next.selected && clipsSelection() ? "" : undefined);
    toggle(row, "bmesh-row-open", next.open);
    setAttr(row, "aria-selected", next.selected ? "true" : undefined);
    setAttr(row, "aria-current", next.open ? "true" : undefined);
    setAttr(row, "aria-rowindex", String(aria.rowIndex));
    setAttr(row, "aria-level", aria.level === undefined ? undefined : String(aria.level));
    setAttr(row, "aria-posinset", aria.posInSet === undefined ? undefined : String(aria.posInSet));
    setAttr(row, "aria-setsize", aria.setSize === undefined ? undefined : String(aria.setSize));
    setAttr(row, "aria-expanded", aria.expanded === undefined ? undefined : String(aria.expanded));
    const parityIndex = aria.displayIndex ?? aria.rowIndex;
    setAttr(row, "data-bmesh-row-parity", parityIndex % 2 === 0 ? "even" : "odd");
    if (ownedHighlights !== next.highlights) {
      // App classes may change the row's font: its cells keep their overflow clip (cell-fit.ts).
      setAttr(row, "data-bmesh-row-highlighted", next.highlights.length > 0 ? "" : undefined);
      for (const className of ownedHighlights) {
        if (!next.highlights.includes(className)) row.classList.remove(className);
      }
      for (const className of next.highlights) row.classList.add(className);
      ownedHighlights = next.highlights;
    }
    // Cells: only when something cell-visible changed.
    if (
      (previous === undefined && !isPlain(next)) ||
      (previous !== undefined && cellsDiffer(previous, next))
    ) {
      for (const cell of cellsOf(row)) applyCell(cell, next);
    }
  };

  return {
    apply,
    refreshCells() {
      if (state === undefined || isPlain(state)) return;
      for (const cell of cellsOf(row)) applyCell(cell, state);
    },
    dispose() {
      if (state !== undefined && !isPlain(state)) {
        for (const cell of cellsOf(row)) applyCell(cell, undefined);
      }
      state = undefined;
      for (const className of ownedHighlights) row.classList.remove(className);
      ownedHighlights = [];
      row.classList.remove("bmesh-row-selected", "bmesh-row-open");
      for (const name of [
        "aria-selected",
        "aria-current",
        "aria-rowindex",
        "aria-level",
        "aria-posinset",
        "aria-setsize",
        "aria-expanded",
        "data-bmesh-row-parity",
        ROW_CLIP_ATTR,
        "data-bmesh-row-highlighted",
      ]) {
        row.removeAttribute(name);
      }
    },
  };
};
