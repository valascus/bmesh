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
import { useCallback, type ReactElement } from "react";
import {
  canSelectAllMatching,
  canSelectGroups,
  encodePathKey,
  ROOT_PATH_KEY,
  toggleGroupSelection,
  triState,
  type GridApi,
  type MessageParams,
  type RenderRow,
} from "@bmesh/core";
import { formatGridMessage, formatSelectionMessage } from "@bmesh/core/internal";
import { gridOptionsOf, rowCheckboxPart } from "../hooks/grid-options";
import { listen } from "../interactions/listen";
import { formatLiveAnnouncement } from "../interactions/live-announcements";
import { extendRowSelection, toggleRowSelection } from "../interactions/selection-reducer";
import { interactionPolicyOf, mayTick } from "../interactions/use-grid-interactions";
import { gridSourceOf } from "../store/grid-source";
import type { ReactColumnOverlay } from "../types/react-column-overlay";
import { selectLoadedOnly, shownCount, takesLoadedOnly } from "./shown-count";
import { internalOf } from "../internal-api";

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
  else if (element.getAttribute(name) !== value) element.setAttribute(name, value);
};

/** Puts the checkboxes into the grid around `host` and keeps them right. Returns the detach. */
const attachCheckboxes = <TRow,>(
  api: GridApi<TRow>,
  host: HTMLElement,
  hasHeader: boolean,
  announce: HeaderProps<TRow>["announce"],
): (() => void) => {
  const grid = host.closest<HTMLElement>(".bmesh")!;
  /** Not of a grid inside a row of this one: that has a column of its own, or none. */
  const isOwn = (element: Element): boolean => element.closest(".bmesh") === grid;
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
  const own = (
    key: "grid.rowNameFallback" | "grid.selectAllMatching" | "grid.selectLoadedOnly",
  ): string => formatGridMessage(messages, key, locale ?? "en-US");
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
    setAttr(box, "aria-label", row && rowName ? nameOfRow(rowName(row)) : unnamed);
    box.disabled = !mayTick(api, rowId);
    if (options.get("getTestId")) {
      const index = internalOf(api)._displayRows().indexOf(rowId);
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
  const rowBoxes = (): HTMLInputElement[] =>
    [...grid.querySelectorAll<HTMLInputElement>(`[${ROW_ID}] ${CELL} > input`)].filter(isOwn);

  // ── Groups ──

  /** The group row that each slot was named for. */
  const slots = new Map<HTMLElement, RenderRow<TRow>>();
  /** Why no group can be ticked now, in words (INV-23). */
  const whyNot = (): string | undefined =>
    api.getSnapshot().selectionResolving
      ? text("bmesh.selection.updating")
      : canSelectGroups(api).ok
        ? undefined
        : text("bmesh.selection.noGroups");
  let reason: string | undefined;
  const showGroup = (slot: HTMLElement, isChanged: boolean): void => {
    const row = api.getRenderRow(idOf(slot));
    const box = boxIn(slot);
    if (row?.kind !== "group" || !box || (!isChanged && slots.get(slot) === row)) return;
    slots.set(slot, row);
    const { rowCount } = row.group;
    const path = row.group.path.map((p) => ({ field: String(p.field), value: p.key }));
    show(box, triState(api.getSelection(), encodePathKey(path)));
    // Not `disabled`: it says why (§8.4.4b). A click does nothing then: `toggleGroupSelection` refuses it.
    const why =
      reason ?? (canSelectGroups(api, path).ok ? undefined : text("bmesh.selection.noGroup"));
    setAttr(box, "aria-disabled", why && "true");
    setAttr(box, "title", why);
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

  let headerState: State = "none";
  let headerTimer: ReturnType<typeof setTimeout> | undefined;
  const showHeader = (): void => {
    clearTimeout(headerTimer);
    if (!headerBox) return;
    const { selection, totalCount, rows, queryState } = api.getSnapshot();
    let isEmpty =
      (totalCount === 0 && api.getCapabilities().totalCount === "exact") ||
      (queryState.kind === "success" && rows.length === 0);
    const isWhole = canSelectAllMatching(api).ok;
    headerState = triState(selection, ROOT_PATH_KEY);
    if (!isWhole) {
      // INV-23: only what it can do. Rows that are ticked elsewhere still show.
      const ids = api.getLoadedRowIds();
      isEmpty ||= ids.length === 0;
      if (headerState !== "none") {
        headerState = !isEmpty && ids.every(api.isRowSelected) ? "all" : "partial";
      }
    }
    // A ticked group that is empty by now, or a select-all without any of its rows, selects nothing.
    // Not when a ticked group has no count (E-67): there is no number then.
    if (headerState === "partial" && shownCount(api).count === 0) headerState = "none";
    show(headerBox, headerState);
    headerBox.disabled = isEmpty;
    const name = isWhole ? own("grid.selectAllMatching") : text("bmesh.selection.loadedRows");
    setAttr(headerBox, "aria-label", name);
    setAttr(headerBox, "title", takesLoadedOnly(api) ? own("grid.selectLoadedOnly") : undefined);
  };
  const toggleHeader = (): void => {
    showHeader();
    if (headerBox!.disabled) return;
    if (canSelectAllMatching(api).ok) {
      if (headerState === "all") api.clearSelection();
      else api.selectAllMatching();
    } else if (headerState === "all") api.deselectRows(api.getLoadedRowIds());
    else {
      const rowIds = api.getLoadedRowIds();
      selectLoadedOnly(api, rowIds.length, () => api.selectRows(rowIds));
    }
  };

  // ── Boxes come and go with the rows ──

  const add = (place: HTMLElement): void => {
    const row = place.closest(`[${ROW_ID}]`);
    // Another grid inside a row has its own; a child row is never selected (DV-05-22).
    if (!row || !isOwn(place) || row.matches(".bmesh-child-row") || boxIn(place)) return;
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
        if (slots.has(element)) showGroup(element, true);
        else if (element.hasAttribute(ROW_ID) && isOwn(element)) {
          const box = boxIn(element.querySelector(CELL));
          if (box) box.checked = isTicked(element);
        }
        continue;
      }
      // Something took a box out: it comes back.
      if (removedNodes.length > 0) {
        if (element === host && headerBox) host.append(headerBox);
        else if (element.matches(PLACE)) add(element);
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
    const wasReason = reason;
    if (slots.size > 0) reason = whyNot();
    const isChanged = isReworded || before.selection !== seen.selection || reason !== wasReason;
    if (isChanged || isMoved) for (const slot of slots.keys()) showGroup(slot, isChanged);
    // A scroll changes nothing for a box that stands for every matching row.
    const isScroll =
      !isChanged &&
      before.viewport !== seen.viewport &&
      before.totalCount === seen.totalCount &&
      before.queryState.kind === seen.queryState.kind;
    if (!isScroll) showHeader();
    else if (headerBox && !canSelectAllMatching(api).ok) {
      // A scroll can load rows, and the box asks each loaded one: when it rests.
      clearTimeout(headerTimer);
      headerTimer = setTimeout(showHeader, 100);
    }
  });
  /** New callbacks of the app: its rule and its names, for the boxes that are there. */
  let { rowName: namedBy, isRowSelectable: ruledBy } = interactionPolicyOf(api);
  const unsubscribeOptions = options.subscribe(() => {
    const { rowName, isRowSelectable } = interactionPolicyOf(api);
    if (rowName === namedBy && isRowSelectable === ruledBy) return;
    namedBy = rowName;
    ruledBy = isRowSelectable;
    rowBoxes().forEach(describe);
  });

  // ── Clicks ──

  const placeOf = (event: Event): HTMLElement | undefined => {
    const place = (event.target as Element).closest<HTMLElement>(PLACE);
    return place && isOwn(place) && boxIn(place) ? place : undefined;
  };
  let isPressed = false;
  const stop = listen(grid, [
    ["pointerdown", (event) => void (isPressed = placeOf(event) !== undefined), true],
    [
      "click",
      (event: MouseEvent) => {
        const place = placeOf(event);
        // Not a click on the row: it neither opens it nor selects it alone. Nor is a press that slipped
        // from a box into the next cell (`detail` is 0 for a click without a press).
        if (place || (isPressed && event.detail > 0)) event.preventDefault();
        if (!place) return;
        const box = boxIn(place)!;
        if (box === headerBox) toggleHeader();
        else if (place.hasAttribute(SLOT)) toggleGroupSelection(api, idOf(place));
        else if (!mayTick(api, idOf(place))) describe(box);
        else if (!event.shiftKey) toggleRowSelection(api, idOf(place));
        else if (extendRowSelection(api, idOf(place), interactionPolicyOf(api).rangeLimit)) {
          announce?.(formatLiveAnnouncement({ kind: "rangeResolving" }, api.getSnapshot()));
        }
        if (event.target !== box) return;
        // The browser puts back what the box was before the click, after this.
        setTimeout(() => {
          if (box === headerBox) showHeader();
          else if (!box.isConnected) return;
          else if (place.hasAttribute(SLOT)) showGroup(place, true);
          else box.checked = isTicked(place.closest(`[${ROW_ID}]`)!);
        });
      },
      true,
    ],
    // Two quick ticks are no double click on the row.
    [
      "dblclick",
      (event: MouseEvent) => {
        if (placeOf(event)) event.stopPropagation();
      },
      true,
    ],
  ]);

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
    unsubscribeOptions();
    clearTimeout(headerTimer);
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

/** An overlay for a grid of any row, so that the rows are inferred from what stands beside it. */
interface SelectionColumn {
  id: string;
  type: "selection";
  width: number;
  pinned: "start" | "end";
  renderHeader: <TRow>(props: HeaderProps<TRow>) => ReactElement;
}

/**
 * A column of checkboxes, for the `columns` of `useGridApi`: `columns: [selectionColumn(), ...]`. It
 * needs the header of the grid (`<BMesh>`, or `<BMesh.Header>` among the parts). Group rows get a
 * checkbox too. The names come from the messages and `interaction.rowName`.
 */
export const selectionColumn = <_TRow = unknown,>({
  header = "checkbox",
  width = 40,
  pin = "start",
}: SelectionColumnOptions = {}): SelectionColumn => ({
  id: SELECTION_COLUMN_ID,
  type: "selection",
  width,
  pinned: pin,
  renderHeader: header === "none" ? renderBare : renderBox,
});
