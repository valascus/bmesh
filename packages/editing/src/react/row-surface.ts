/**
 * Puts the fields of the open rows into the cells of the grid, and the focus into a field. Each field is in an
 * element that React keeps in an empty holder beside the grid and that moves into the cell; no portal, which
 * would listen to every event once more for each field. The renderer of the grid knows nothing of it.
 */
import type { GridApi } from "@bmesh/core";
import { activeElementOf, listenAround, rootsOf } from "@bmesh/core/internal";
import type { RowSession } from "../row/row-session";
import { quote, revealColumn } from "./cell-surface";
import { FIELD } from "./draft-field";
import { placeTip } from "./message-tip";

/** The elements that hold the fields, by `keyOf`. */
export type Hosts = Map<string, HTMLElement>;
/** Without a column: the element of the whole row. */
export const keyOf = (rowId: string, columnId = ""): string => `${rowId}\u0000${columnId}`;

/** Of the words about a row. No column can have it: the id of a field has a hyphen there. */
export const noteIdOf = (prefix: string, rowId: string): string => `${prefix}+${rowId}`;

export interface RowSurface {
  /** Puts what is drawn and is not in its cell there. Called after each commit. */
  place(): void;
  /** Now, or once the field is drawn. */
  focus(rowId: string, columnId: string): void;
  focusCell(rowId: string, columnId: string | undefined): void;
  /** To the next control of the same editor of a whole row; false when there is none. */
  step(from: Element, by: 1 | -1): boolean;
  /** Shows the error of the field with the focus below it, or that of its row, or nothing. */
  explain(): void;
  /** Takes an element out of its cell. The focus in it goes to that cell. */
  release(element: HTMLElement): void;
  dispose(): void;
}

const EDIT = "data-bmesh-edit";
/** The grid takes all controls in it out of the tab order, so `tabindex` says nothing. */
const CONTROLS = "input,select,textarea,button,a[href],[tabindex],[contenteditable='true']";

export const createRowSurface = <TRow>(
  grid: HTMLElement,
  api: GridApi<TRow>,
  session: RowSession<TRow>,
  hosts: Hosts,
  /** The ids of the fields and of the words of a row start with it. */
  prefix: string,
  tip: HTMLElement,
): RowSurface => {
  const { ownerDocument: doc } = grid;
  const view = doc.defaultView!;
  const listening = new AbortController();
  let wanted: { readonly rowId: string; readonly columnId: string } | undefined;
  /** The focus is moved from here, and not by the user. */
  let isMoving = false;
  let isObserving = false;

  const rowOf = (rowId: string): HTMLElement | undefined => {
    for (const row of grid.querySelectorAll<HTMLElement>(`[data-bmesh-row-id="${quote(rowId)}"]`)) {
      if (row.closest("[data-bmesh-root]") === grid) return row; // not a grid inside a detail row
    }
    return undefined;
  };
  const cellOf = (rowId: string, columnId: string): HTMLElement | null | undefined =>
    rowOf(rowId)?.querySelector<HTMLElement>(`[data-bmesh-column-id="${quote(columnId)}"]`);
  const focusOn = (element: HTMLElement): void => {
    isMoving = true;
    element.focus({ preventScroll: true });
    isMoving = false;
  };
  const focusGrid = (): void => focusOn(grid.querySelector<HTMLElement>('[tabindex="0"]') ?? grid);

  const step: RowSurface["step"] = (from, by) => {
    const host = from.closest("[data-bmesh-editor][data-bmesh-column-id]");
    const controls = [...(host?.querySelectorAll<HTMLElement>(CONTROLS) ?? [])].filter(
      (each) => !each.matches(":disabled"),
    );
    const next = controls[controls.indexOf(from as HTMLElement) + by];
    if (next) focusOn(next);
    return next !== undefined;
  };
  const tryFocus = (): void => {
    if (wanted === undefined) return;
    const { rowId, columnId } = wanted;
    const control =
      rootsOf(grid)[0].getElementById(`${prefix}-${rowId}-${columnId}`) ??
      hosts.get(keyOf(rowId))?.querySelector<HTMLElement>(`[${FIELD}]`);
    const cell = control?.closest(`[${EDIT}]`);
    if (!control || !cell) return;
    wanted = undefined;
    focusOn(control);
    cell.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    if (control instanceof view.HTMLInputElement) control.select();
  };
  const place = (): void => {
    if (hosts.size > 0 !== isObserving) {
      isObserving = !isObserving;
      if (isObserving) observer.observe(grid, { childList: true, subtree: true });
      else observer.disconnect();
    }
    for (const [key, element] of hosts) {
      // On every frame of a scroll: most are where they belong.
      if (element.isConnected && element.parentElement!.hasAttribute(EDIT)) continue;
      const [rowId, columnId] = key.split("\u0000") as [string, string];
      const cell = columnId === "" ? rowOf(rowId) : cellOf(rowId, columnId);
      cell?.append(element);
      cell?.setAttribute(EDIT, "editing");
    }
    tryFocus();
  };
  // A cell can come without a commit of the fields: a column that is scrolled in.
  const observer = new view.MutationObserver((records) => {
    if (records.some(({ target }) => !(target as Element).closest?.("[data-bmesh-editor]"))) {
      place();
    }
  });

  const explain = (): void => {
    const field = activeElementOf(grid);
    const rowId = grid.contains(field)
      ? field!
          .closest("[data-bmesh-editor]")
          ?.closest("[data-bmesh-row-id]")
          ?.getAttribute("data-bmesh-row-id")
      : undefined;
    const words = (id: string | null | undefined): string =>
      (id && rootsOf(grid)[0].getElementById(id)?.textContent) || "";
    const text = rowId
      ? words(field!.getAttribute("aria-describedby")) || words(noteIdOf(prefix, rowId))
      : "";
    placeTip(tip, text === "" ? undefined : field!.getBoundingClientRect(), text);
  };

  const on = (type: string, listener: (event: Event) => void): void =>
    listenAround(grid, type, listener, listening.signal);
  on("focusin", (event) => {
    const element = event.target as HTMLElement;
    if (!isMoving) session._acted();
    const row = grid.contains(element) && element.closest("[data-bmesh-row-id]");
    const rowId = row && row.getAttribute("data-bmesh-row-id");
    // Most moves of the focus are in closed rows: the page is searched for open ones only.
    if (!rowId || !session.isOpen(rowId) || row !== rowOf(rowId)) return;
    const columnId =
      element.closest("[data-bmesh-column-id]")?.getAttribute("data-bmesh-column-id") ?? undefined;
    if (element.closest("[data-bmesh-editor]")) {
      // Before the grid hears of it: it would ask for the focus on the cell, which ends a composition, closes
      // an open list and loses the caret.
      const { focusedCell } = api.getSnapshot();
      if (focusedCell?.rowId !== rowId || (columnId && focusedCell.columnId !== columnId)) {
        api.focusCell(rowId, columnId, true);
      }
      // The tab stop of the grid is the editor of the whole row itself.
      if (element.hasAttribute("data-bmesh-editor")) step(element, 1);
      return;
    }
    // The grid puts the focus on a cell: here that is its field.
    if (!columnId || element.getAttribute("data-bmesh-column-id") !== columnId) return;
    if (session.getCell(rowId, columnId).isLocked) return;
    wanted = { rowId, columnId };
    tryFocus();
  });
  on("pointerdown", () => {
    session._acted();
    wanted = undefined; // a field that is still to be drawn does not take the focus back
  });
  on("scroll", () => {
    if (tip.hasAttribute("data-visible")) explain();
  });

  return {
    place,
    focus(rowId, columnId) {
      wanted = { rowId, columnId };
      revealColumn(api, grid, columnId);
      if (rowOf(rowId) === undefined && !api.scrollToRow(rowId).ok) {
        // Its block is not read yet.
        const top = (session.getRow(rowId).number - 1) * api.getSnapshot().viewport.rowHeight;
        grid.querySelector(".bmesh-viewport")!.scrollTop = top;
      }
      place();
    },
    focusCell(rowId, columnId) {
      wanted = undefined;
      api.focusCell(rowId, columnId);
      const { focusedCell } = api.getSnapshot();
      const cell = cellOf(rowId, columnId ?? focusedCell?.columnId ?? "");
      if (!cell) {
        focusGrid();
        return;
      }
      if (!cell.hasAttribute("tabindex")) cell.tabIndex = -1;
      focusOn(cell);
    },
    step,
    explain,
    release(element) {
      const cell = element.parentElement;
      const hadFocus = element.contains(activeElementOf(grid));
      cell?.removeAttribute(EDIT);
      element.remove();
      if (!hadFocus) return;
      // Once React is done, and only if nobody else has given the focus a place.
      queueMicrotask(() => {
        if (activeElementOf(grid) !== grid.ownerDocument.body) return;
        if (cell?.isConnected && cell.hasAttribute("data-bmesh-column-id")) focusOn(cell);
        else focusGrid();
      });
    },
    dispose() {
      observer.disconnect();
      listening.abort();
      placeTip(tip, undefined);
    },
  };
};
