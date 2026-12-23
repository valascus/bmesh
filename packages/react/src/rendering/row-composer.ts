/**
 * Row composer (phase v2-02 §3, D-5). Writes a row's interaction state to its DOM without a React
 * render: `aria-selected`, `aria-current` (open row), `aria-rowindex` (INV-18), the selected /
 * open / highlight / banded classes on the row, and the focused and range classes and attributes on
 * its cells. Every class and attribute it writes is owned and cleared by `dispose`, so a row element
 * never carries another row's styling (T-RN-09).
 *
 * Selecting a row writes the row alone, so select-all costs a few writes per row and not one per
 * cell (PF-SELECT). `aria-selected` is on the row, and on the cells that a screen reader needs it on:
 * the focused cell of a selected row and the cells of a range.
 */
import { cellIn } from "../interactions/focus-controller";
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

/** Cells of THIS row (skips cells of a grid nested inside a cell). */
const cellsOf = (row: HTMLElement): HTMLElement[] =>
  [...row.querySelectorAll<HTMLElement>("[data-bmesh-column-id]")].filter(
    (cell) => cell.closest("[data-bmesh-row-id]") === row,
  );

const applyCell = (cell: HTMLElement, state: RowState | undefined): void => {
  const columnId = cell.getAttribute("data-bmesh-column-id");
  const focused = state?.focusedColumnId === columnId;
  const index = Number(cell.getAttribute("aria-colindex")) - 1;
  const ranged = state?.rangeSpans.some(([start, end]) => index >= start && index <= end) ?? false;
  toggle(cell, "bmesh-cell-focused", focused);
  toggle(cell, "bmesh-cell-range-selected", ranged);
  setAttr(cell, "aria-selected", ranged || (focused && state?.selected) ? "true" : undefined);
  // `aria-current` belongs to the open row only (§8.17); the focus controller owns `tabIndex=0`.
  setAttr(cell, "data-bmesh-focused", focused ? "true" : undefined);
  const { activeElement } = cell.ownerDocument;
  if (focused ? !cell.hasAttribute("tabindex") : cell.tabIndex === 0 && activeElement !== cell) {
    cell.tabIndex = -1;
  }
};

/**
 * Brings the cells of `row` from `previous` to `next`. Without a range only the focused cell, before
 * and now, shows anything: freshly created cells already match a state that shows nothing.
 */
const applyCells = (
  row: HTMLElement,
  previous: RowState | undefined,
  next: RowState | undefined,
): void => {
  if (previous?.rangeSpans[0] || next?.rangeSpans[0]) {
    for (const cell of cellsOf(row)) applyCell(cell, next);
    return;
  }
  for (const id of new Set([previous?.focusedColumnId, next?.focusedColumnId])) {
    const cell = id === undefined ? null : cellIn(row, id);
    if (cell !== null) applyCell(cell, next);
  }
};

/** On the row of the focused cell: its cells keep their overflow clip (styles.css). */
const ROW_FOCUSED_ATTR = "data-bmesh-row-focused";
/** On a selected row whose cells keep their overflow clip (`CellFit.clipsSelection`). */
export const ROW_CLIP_ATTR = "data-bmesh-row-clip";

export const createRowComposer = (
  row: HTMLElement,
  clipsSelection: () => boolean = () => true,
): RowComposer => {
  let state: RowState | undefined;
  /** What the structural attributes say: most changes are of the state alone. */
  let shownAria: RowAria | undefined;
  let ownedHighlights: readonly string[] = [];

  const apply = (next: RowState, aria: RowAria): void => {
    const previous = state;
    state = next;
    // Row.
    if (previous?.selected !== next.selected) {
      toggle(row, "bmesh-row-selected", next.selected);
      setAttr(row, "aria-selected", next.selected ? "true" : undefined);
    }
    setAttr(row, ROW_CLIP_ATTR, next.selected && clipsSelection() ? "" : undefined);
    setAttr(row, ROW_FOCUSED_ATTR, next.focusedColumnId === undefined ? undefined : "");
    if (previous?.open !== next.open) {
      toggle(row, "bmesh-row-open", next.open);
      setAttr(row, "aria-current", next.open ? "true" : undefined);
    }
    if (aria !== shownAria) {
      shownAria = aria;
      setAttr(row, "aria-rowindex", String(aria.rowIndex));
      setAttr(row, "aria-level", aria.level?.toString());
      setAttr(row, "aria-posinset", aria.posInSet?.toString());
      setAttr(row, "aria-setsize", aria.setSize?.toString());
      setAttr(row, "aria-expanded", aria.expanded?.toString());
      const isOdd = (aria.displayIndex ?? aria.rowIndex) % 2;
      setAttr(row, "data-bmesh-row-parity", isOdd ? "odd" : "even");
    }
    if (ownedHighlights !== next.highlights) {
      // App classes may change the row's font: its cells keep their overflow clip (cell-fit.ts).
      setAttr(row, "data-bmesh-row-highlighted", next.highlights.length > 0 ? "" : undefined);
      for (const className of ownedHighlights) {
        if (!next.highlights.includes(className)) row.classList.remove(className);
      }
      // One by one: `add()` without a class would still write the attribute.
      for (const className of next.highlights) row.classList.add(className);
      ownedHighlights = next.highlights;
    }
    if (previous !== next) applyCells(row, previous, next);
  };

  return {
    apply,
    refreshCells() {
      applyCells(row, undefined, state);
    },
    dispose() {
      applyCells(row, state, undefined);
      state = shownAria = undefined;
      row.classList.remove("bmesh-row-selected", "bmesh-row-open", ...ownedHighlights);
      ownedHighlights = [];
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
        ROW_FOCUSED_ATTR,
        "data-bmesh-row-highlighted",
      ]) {
        row.removeAttribute(name);
      }
    },
  };
};
