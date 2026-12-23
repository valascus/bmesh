/**
 * The checkbox column (master plan §7.7, §8.4, R-PRO-10, R-PRO-11, R-PRO-23), an import of its own: a
 * grid without it bundles nothing of this file.
 *
 * The boxes are plain DOM, one `<input>` per row, and React knows none of them. The header cell of the
 * column runs {@link attachCheckboxes}: a mutation observer puts a box into the cells that rows bring
 * along, and copies `aria-selected`, which the row composer writes, to the box of that row. So a tick
 * writes one row and renders nothing, and the code of a scroll frame does not know of this column.
 *
 * The boxes take no pointer events (styles.css): a click on one is a click on its cell, which keeps the
 * DOM focus on the cell, where the keys of the grid are. A screen reader clicks the box itself.
 */
import { useCallback } from "react";
import {
  canSelectAllMatching,
  encodePathKey,
  formatGridMessage,
  formatSelectionMessage,
  ROOT_PATH_KEY,
  toggleGroupSelection,
  triState,
  type GridApi,
  type MessageParams,
  type RenderRow,
} from "@bmesh/core";
import { gridOptionsOf, rowCheckboxPart } from "../hooks/grid-options";
import { listen } from "../interactions/listen";
import { formatLiveAnnouncement } from "../interactions/live-announcements";
import { extendRowSelection, toggleRowSelection } from "../interactions/selection-reducer";
import { interactionPolicyOf } from "../interactions/use-grid-interactions";
import { gridSourceOf } from "../store/grid-source";
import type { ReactColumnOverlay } from "../types/react-column-overlay";

export interface SelectionColumnOptions {
  /** `"none"`: no checkbox for all rows (R-APP-36). Default `"checkbox"`. */
  readonly header?: "checkbox" | "none";
  /** Default 40 px. */
  readonly width?: number;
  /** The side it is pinned to; it is the first column there. Default `"start"`. */
  readonly pin?: "start" | "end";
}

export const SELECTION_COLUMN_ID = "bmesh:selection";

type HeaderProps<TRow> = Parameters<NonNullable<ReactColumnOverlay<TRow>["renderHeader"]>>[0];
type State = "all" | "none" | "partial";

const CELL = '[data-bmesh-column-type="selection"]';
const SLOT = "data-bmesh-group-checkbox";
// Written out: a bundler keeps a template that it cannot fold, in apps without this column too.
const PLACE = '[data-bmesh-column-type="selection"],[data-bmesh-group-checkbox]';
const ROW_ID = "data-bmesh-row-id";

const boxIn = (place: Element | null | undefined): HTMLInputElement | null | undefined =>
  place?.querySelector<HTMLInputElement>("input.bmesh-checkbox");
const idOf = (place: Element): string => place.closest(`[${ROW_ID}]`)!.getAttribute(ROW_ID)!;
const show = (box: HTMLInputElement, state: State): void => {
  box.checked = state === "all";
  box.indeterminate = state === "partial";
};
const setAttr = (element: Element, name: string, value: string | undefined): void => {
  if (value === undefined) element.removeAttribute(name);
  else element.setAttribute(name, value);
};

/** Puts the checkboxes into the grid around `host` and keeps them right. Returns the detach. */
const attachCheckboxes = <TRow,>(
  api: GridApi<TRow>,
  host: HTMLElement,
  hasHeader: boolean,
  announce: HeaderProps<TRow>["announce"],
): (() => void) => {
  const grid = host.closest<HTMLElement>(".bmesh")!;
  const options = gridOptionsOf(api);
  const blank = document.createElement("input");
  blank.type = "checkbox";
  blank.className = "bmesh-checkbox";
  blank.tabIndex = -1;
  const headerBox = hasHeader ? (blank.cloneNode() as HTMLInputElement) : undefined;

  let seen = api.getSnapshot();
  // `setMessages` and `setLocale` write into the snapshot.
  let { messages, locale } = seen;
  const text = (
    key: Parameters<typeof formatSelectionMessage>[1],
    params?: MessageParams,
    count?: number,
  ): string => formatSelectionMessage(messages, key, locale ?? "en-US", params, count);
  /** These two every grid has. */
  const own = (key: "grid.rowNameFallback" | "grid.selectAllMatching"): string =>
    formatGridMessage(messages, key, locale ?? "en-US");
  const nameOfRow = (rowName = own("grid.rowNameFallback")): string =>
    text("bmesh.selection.row", { rowName });
  /** The name of every row while the app names none. */
  let unnamed = nameOfRow();

  // ── Rows ──

  /** What a patch of its row can change: only for apps that name rows or lock some out. */
  const rowListeners = new Map<Element, () => void>();
  const describe = (box: HTMLInputElement): void => {
    const rowId = idOf(box);
    const { rowName, isRowSelectable } = interactionPolicyOf(api);
    const row = rowName || isRowSelectable ? api.getRow(rowId) : undefined;
    box.setAttribute("aria-label", row && rowName ? nameOfRow(rowName(row)) : unnamed);
    box.disabled = row !== undefined && isRowSelectable?.(row) === false;
    if (options.get("getTestId")) {
      const index = api._displayRows().indexOf(rowId);
      const part = index === undefined ? undefined : options.testId(rowCheckboxPart(index));
      setAttr(box, "data-testid", part);
    }
    if (row && !rowListeners.has(box)) {
      rowListeners.set(
        box,
        api.subscribeRow(rowId, () => describe(box)),
      );
    }
  };
  const isTicked = (row: Element): boolean => row.getAttribute("aria-selected") === "true";
  const rowBoxes = () => grid.querySelectorAll<HTMLInputElement>(`[${ROW_ID}] ${CELL} > input`);

  // ── Groups ──

  /** The group row that each slot was named for. */
  const slots = new Map<HTMLElement, RenderRow<TRow>>();
  const showGroup = (slot: HTMLElement, isChanged: boolean): void => {
    const row = api.getRenderRow(idOf(slot));
    const box = boxIn(slot);
    if (row?.kind !== "group" || !box || (!isChanged && slots.get(slot) === row)) return;
    slots.set(slot, row);
    const { selection, selectionResolving } = api.getSnapshot();
    const { path, rowCount } = row.group;
    const key = encodePathKey(path.map((p) => ({ field: String(p.field), value: p.key })));
    show(box, triState(selection, key));
    // Not `disabled`: it is for a moment, and says why (§8.4.4b).
    setAttr(box, "aria-disabled", selectionResolving && "true");
    setAttr(box, "title", selectionResolving && text("bmesh.selection.updating"));
    const label = slot.getAttribute(SLOT)!;
    const count = rowCount as number | null;
    box.setAttribute(
      "aria-label",
      count === null
        ? text("bmesh.group.selectUncounted", { label })
        : text("bmesh.group.select", { label, count: count.toLocaleString(locale) }, count),
    );
  };

  // ── Header ──

  const drawnIds = (): string[] =>
    api.getSnapshot().rows.flatMap((row) => (row.kind === "data" ? [row.rowId] : []));
  let headerState: State = "none";
  const showHeader = (): void => {
    if (!headerBox) return;
    const { selection, totalCount, rows, queryState } = api.getSnapshot();
    let isEmpty =
      (totalCount === 0 && api.getCapabilities().totalCount === "exact") ||
      (queryState.kind === "success" && rows.length === 0);
    const isWhole = canSelectAllMatching(api).ok;
    headerState = triState(selection, ROOT_PATH_KEY);
    if (!isWhole) {
      // INV-23: only what it can do. Rows that are ticked elsewhere still show.
      const ids = drawnIds();
      const ticked = ids.filter(api.isRowSelected).length;
      if (ticked > 0) headerState = ticked === ids.length ? "all" : "partial";
      else if (headerState !== "none") headerState = "partial";
      isEmpty ||= ids.length === 0;
    }
    show(headerBox, headerState);
    headerBox.disabled = isEmpty;
    const name = isWhole ? own("grid.selectAllMatching") : text("bmesh.selection.loadedRows");
    if (headerBox.getAttribute("aria-label") !== name) headerBox.setAttribute("aria-label", name);
  };
  const toggleHeader = (): void => {
    if (canSelectAllMatching(api).ok) {
      if (headerState === "all") api.clearSelection();
      else api.selectAllMatching();
    } else if (headerState === "all") api.deselectRows(drawnIds());
    else api.selectRows(drawnIds());
  };

  // ── Boxes come and go with the rows ──

  const add = (place: HTMLElement): void => {
    const row = place.closest(`[${ROW_ID}]`);
    // Another grid inside a row has its own; a child row is never selected (DV-05-22).
    if (row?.closest(".bmesh") !== grid || row.matches(".bmesh-child-row") || boxIn(place)) return;
    const box = blank.cloneNode() as HTMLInputElement;
    if (place.hasAttribute(SLOT)) {
      place.append(box);
      showGroup(place, true);
      place.hidden = false;
      return;
    }
    // As for a chevron: the box acts for its cell, so Enter opens the row and does not enter the box.
    box.setAttribute("data-bmesh-group-toggle", "");
    box.checked = isTicked(row);
    place.append(box);
    describe(box);
  };
  const addIn = (root: Element): void => {
    if (root.matches(PLACE)) add(root as HTMLElement);
    else if (root.firstElementChild) {
      for (const place of root.querySelectorAll<HTMLElement>(PLACE)) add(place);
    }
  };
  const observer = new MutationObserver((records) => {
    let isGone = false;
    for (const { type, target, addedNodes, removedNodes } of records) {
      const element = target as HTMLElement;
      if (type === "attributes") {
        if (element.hasAttribute(SLOT)) showGroup(element, true);
        else if (element.hasAttribute(ROW_ID)) {
          const box = boxIn(element);
          if (box) box.checked = isTicked(element);
        }
        continue;
      }
      // The cells of the columns that scroll: none of them is ours.
      if (element.classList.contains("bmesh-row-inner")) continue;
      for (const node of addedNodes) if (node.nodeType === 1) addIn(node as Element);
      isGone ||= removedNodes.length > 0;
    }
    if (!isGone) return;
    for (const [box, off] of rowListeners) {
      if (box.isConnected) continue;
      off();
      rowListeners.delete(box);
    }
    for (const slot of slots.keys()) if (!slot.isConnected) slots.delete(slot);
  });

  const unsubscribe = gridSourceOf(api).subscribeSnapshot(() => {
    const before = seen;
    seen = api.getSnapshot();
    const isReworded = messages !== seen.messages || locale !== seen.locale;
    if (isReworded) {
      ({ messages, locale } = seen);
      unnamed = nameOfRow();
    }
    const isMoved = before.rows !== seen.rows;
    if (isReworded || (isMoved && options.get("getTestId"))) rowBoxes().forEach(describe);
    const isChanged =
      isReworded ||
      before.selection !== seen.selection ||
      before.selectionResolving !== seen.selectionResolving;
    if (isChanged || isMoved) for (const slot of slots.keys()) showGroup(slot, isChanged);
    // A scroll changes nothing for a box that stands for every matching row.
    const isScroll =
      !isChanged &&
      before.viewport !== seen.viewport &&
      before.totalCount === seen.totalCount &&
      before.queryState.kind === seen.queryState.kind;
    if (!isScroll || !canSelectAllMatching(api).ok) showHeader();
  });

  // ── Clicks ──

  const placeOf = (event: Event): HTMLElement | undefined => {
    const place = (event.target as Element).closest<HTMLElement>(PLACE);
    return place?.closest(".bmesh") === grid && boxIn(place) ? place : undefined;
  };
  const stop = listen(
    grid,
    Object.entries({
      click(event: MouseEvent) {
        const place = placeOf(event);
        if (place === undefined) return;
        const box = boxIn(place)!;
        const isOnBox = event.target === box;
        // Not a click on the row: it neither opens it nor selects it alone.
        if (!isOnBox) event.preventDefault();
        if (!box.disabled && !box.hasAttribute("aria-disabled")) {
          if (box === headerBox) toggleHeader();
          else if (place.hasAttribute(SLOT)) toggleGroupSelection(api, idOf(place));
          else if (!event.shiftKey) toggleRowSelection(api, idOf(place));
          else if (extendRowSelection(api, idOf(place), interactionPolicyOf(api).rangeLimit)) {
            announce?.(formatLiveAnnouncement({ kind: "rangeResolving" }, api.getSnapshot()));
          }
        }
        if (!isOnBox) return;
        // The browser ticks the box after this, whatever became of the click.
        setTimeout(() => {
          if (box === headerBox) showHeader();
          else if (!box.isConnected) return;
          else if (place.hasAttribute(SLOT)) showGroup(place, true);
          else box.checked = isTicked(place.closest(`[${ROW_ID}]`)!);
        });
      },
      /** Two quick ticks are no double click on the row. */
      dblclick(event: MouseEvent) {
        if (placeOf(event)) event.stopPropagation();
      },
    }).map(([type, listener]) => [type, listener, true]),
  );

  if (headerBox) {
    setAttr(headerBox, "data-testid", options.testId("select-all"));
    host.append(headerBox);
    showHeader();
  } else host.textContent = text("bmesh.selection.column");
  observer.observe(grid, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["aria-selected", SLOT],
  });
  // After the commit: the rows of it have not written their cells yet.
  let isAttached = true;
  queueMicrotask(() => {
    if (isAttached) addIn(grid);
  });

  return () => {
    isAttached = false;
    observer.disconnect();
    unsubscribe();
    stop();
    for (const off of rowListeners.values()) off();
    for (const box of rowBoxes()) box.remove();
    for (const slot of slots.keys()) {
      slot.hidden = true;
      slot.replaceChildren();
    }
    host.replaceChildren();
  };
};

const SelectionHeader = <TRow,>({
  api,
  announce,
  hasBox,
}: HeaderProps<TRow> & { readonly hasBox: boolean }) => {
  // Runs with the commit; React calls what it returns when the header cell goes.
  const attach = useCallback(
    (host: HTMLSpanElement | null) =>
      host === null ? undefined : attachCheckboxes(api, host, hasBox, announce),
    [api, hasBox, announce],
  );
  return <span ref={attach} className={hasBox ? undefined : "bmesh-visually-hidden"} />;
};

// One function per kind, for all grids: an inline `selectionColumn()` equals the one before it.
const renderBox = <TRow,>(props: HeaderProps<TRow>) => <SelectionHeader {...props} hasBox />;
const renderBare = <TRow,>(props: HeaderProps<TRow>) => (
  <SelectionHeader {...props} hasBox={false} />
);

/**
 * A column of checkboxes, for the `columns` of `useGridApi`: `columns: [selectionColumn(), ...]`. It
 * needs the header of the grid (`<BMesh>`, or `<BMesh.Header>` among the parts). Group rows get a
 * checkbox too. The names come from the messages and `interaction.rowName`.
 */
export const selectionColumn = <TRow,>({
  header = "checkbox",
  width = 40,
  pin = "start",
}: SelectionColumnOptions = {}): ReactColumnOverlay<TRow> => ({
  id: SELECTION_COLUMN_ID,
  type: "selection",
  width,
  pinned: pin,
  renderHeader: header === "none" ? renderBare : renderBox,
});
