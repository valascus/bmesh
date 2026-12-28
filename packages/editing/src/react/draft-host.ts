/**
 * The element of the draft rows, between the header of the grid and its list. It is outside of the list's
 * scroller, so the virtual rows need no correction and the drafts stay in sight; it has a scroller of its own
 * for many drafts, and goes left and right with the list.
 *
 * It also decides where the focus goes when a draft that had it leaves: never to the page (INV-12).
 */
import type { GridApi } from "@bmesh/core";
import { activeElementOf, listenAround, rootsOf } from "@bmesh/core/internal";
import { DRAFT, FIELD } from "./draft-field";
import { placeTip } from "./message-tip";
import { internalOf } from "../internal-api";

export interface FieldTarget {
  readonly draftId: string;
  readonly columnId?: string;
}

export interface BandHost {
  readonly element: HTMLElement;
  show(isShown: boolean): void;
  /** Now, or once the field is drawn. */
  focus(target: FieldTarget): void;
  focused(target: FieldTarget): void;
  /** These drafts became these rows: the focus of one of them goes to the first row. */
  created(rowIds: readonly string[], draftIds: readonly string[]): void;
  /** Called after each commit that brings drafts or takes them away, or changes the columns. */
  settle(): void;
  /** The fields of a row were drawn: the focus may wait for one of them. */
  drawn(): void;
  /**
   * There are this many drafts now. At the end of the task, and before the commit that draws them, it takes
   * the room for those that are new, and tells the grid how high its list is. Then that commit draws the list
   * as well; else the list would hear of it after the layout, and draw its rows again.
   */
  count(drafts: number): void;
  /** Whether the draft with this number (from 1) will be near, as far as can be told before it is drawn. */
  isNear(number: number): boolean;
  /** Calls back once, when the row comes near to what is on screen; at once where nobody can tell. */
  whenNear(row: HTMLElement, callback: () => void): () => void;
  /** Shows the error of the field with the focus below it, or nothing. */
  explain(): void;
  /** Moves the focus to the active cell of the grid. */
  leave(): void;
  dispose(): void;
}

/** Fields are drawn this far, in pixels, above and below what shows of the band. */
const NEAR = 600;

export const createBandHost = <TRow>(
  grid: HTMLElement,
  api: GridApi<TRow>,
  label: string,
  /** The element of the message: in the top layer, where nothing clips it. */
  tip: HTMLElement,
): BandHost => {
  const { ownerDocument: doc } = grid;
  const element = doc.createElement("div");
  // `bmesh-top-band` is what the geometry of the grid measures.
  element.className = "bmesh-drafts bmesh-top-band";
  element.setAttribute("role", "rowgroup");
  element.setAttribute("aria-label", label);
  element.tabIndex = -1; // Firefox makes a tab stop of what can scroll
  let wanted: FieldTarget | undefined;
  /** The field with the focus, and the place of its draft then. */
  let last: { readonly target: FieldTarget; readonly index: number } | undefined;
  let born:
    | { readonly rowIds: readonly string[]; readonly draftIds: readonly string[] }
    | undefined;

  const rows = (): HTMLElement[] => [...element.querySelectorAll<HTMLElement>(`[${DRAFT}]`)];
  const fieldIn = (row: HTMLElement, columnId: string | undefined): HTMLElement | undefined => {
    const fields = [...row.querySelectorAll<HTMLElement>(`[${FIELD}]`)];
    return fields.find((field) => field.getAttribute(FIELD) === columnId) ?? fields[0];
  };
  const viewport = (): HTMLElement | null => grid.querySelector<HTMLElement>(".bmesh-viewport");

  const leave = (): void => {
    const stops = [...grid.querySelectorAll<HTMLElement>('[tabindex="0"]')];
    const cell = stops.find((stop) => !element.contains(stop));
    (cell ?? viewport() ?? grid).focus({ preventScroll: true });
  };
  const tryFocus = (): boolean => {
    if (wanted === undefined || !element.isConnected) return false;
    const { draftId, columnId } = wanted;
    const row = rows().find((each) => each.getAttribute(DRAFT) === draftId);
    const field = row && fieldIn(row, columnId);
    if (field === undefined) {
      row?.scrollIntoView?.({ block: "nearest" }); // its fields are drawn when it is near
      return false;
    }
    wanted = undefined;
    field.focus();
    if (field instanceof doc.defaultView!.HTMLInputElement) field.select();
    return true;
  };

  /** The focus was in a draft that is gone: the page has it now. */
  const rescue = (): void => {
    const active = activeElementOf(grid);
    if (last === undefined || (active !== null && active !== doc.body)) return;
    const { target, index } = last;
    last = undefined;
    const left = rows();
    const near = left[Math.min(index, left.length - 1)];
    const field = near && fieldIn(near, target.columnId);
    if (field !== undefined) {
      field.focus();
      return;
    }
    leave(); // at once, so that no key is lost; then to the item itself, when it is there
    if (!born?.draftIds.includes(target.draftId)) return; // it was removed
    const [first] = born.rowIds;
    const { visibleStart, visibleMain } = api.getSnapshot().columnLayout;
    const columnId = target.columnId ?? [...visibleStart, ...visibleMain][0]?.id;
    if (first !== undefined && api.getRow(first) !== undefined) api.focusCell(first, columnId);
  };

  const explain = (): void => {
    const active = activeElementOf(grid);
    const field = active !== null && element.contains(active) ? active : undefined;
    const id = field?.getAttribute("aria-describedby");
    const text = (id && rootsOf(grid)[0].getElementById(id)?.textContent) || "";
    // Called by every field that is drawn: the box is asked for only when there is something to say.
    placeTip(tip, text === "" ? undefined : field?.getBoundingClientRect(), text);
  };

  const differ = (a: number, b: number): boolean => Math.abs(a - b) >= 1;
  /** Where the band was left. It is somewhere else when a field that got the focus was scrolled into view. */
  let bandAt = 0;
  /**
   * Both ways: a gesture scrolls the list, and the focus the band. Which of the two moved is told by the place
   * of the band and not by the event: on a busy computer the one of the list comes when a field has the focus
   * already. The list is written to only when the band has moved, because that ends a scroll that is running.
   */
  const align = (list: Element): void => {
    if (differ(element.scrollLeft, bandAt)) list.scrollLeft = element.scrollLeft;
    if (element.scrollLeft !== list.scrollLeft) element.scrollLeft = list.scrollLeft;
    bandAt = element.scrollLeft;
  };
  /** Half of the grid at most; the list needs the rest. The end panes line up with those of the list. */
  const highest = (): number =>
    Math.max(2 * api.getSnapshot().viewport.rowHeight, Math.floor(grid.clientHeight / 2));
  const fit = (): void => {
    const list = viewport();
    element.style.maxHeight = `${highest()}px`;
    element.style.height = ""; // of `takeRoom`: the rows are there
    if (list === null) return;
    const bar = list.offsetWidth - list.clientWidth;
    const own = element.offsetWidth - element.clientWidth;
    element.style.setProperty("--bmesh-draft-gutter", `${Math.max(0, bar - own)}px`);
    align(list);
  };
  /** How many there are, as `count` heard last. */
  let drafts = 0;
  let isAsked = false;
  /** The grid was told of a room that was not there yet. */
  let isTold = false;
  const tellRoom = (): void => {
    const list = viewport();
    if (list === null) return;
    const { clientHeight: containerHeight, clientWidth: containerWidth } = list;
    api.setViewport({ containerHeight, containerWidth });
  };
  /**
   * What was told is made true: when drafts came and went meanwhile, the list may be as high as it was, and
   * then its own observer has nothing to say.
   */
  const checkRoom = (): void => {
    if (isTold) tellRoom();
    isTold = false;
  };
  /** The rows that the grid has go over all of its list. They do not while a far scroll loads. */
  const isFilled = (): boolean => {
    const { viewport: view, rowsStartOffset = 0, scrollHeight = 0, ...now } = api.getSnapshot();
    const end = rowsStartOffset + (now.renderRowMetrics?.totalHeight ?? 0);
    const { scrollTop, containerHeight } = view;
    return (
      rowsStartOffset <= scrollTop && end >= Math.min(scrollTop + containerHeight, scrollHeight)
    );
  };
  const takeRoom = (): void => {
    isAsked = false;
    nearby = undefined;
    const drawn = rows();
    const more = drafts - drawn.length;
    // Without a row the band is not in the page; with fewer the list hears of it by itself.
    if (more <= 0 || drawn.length === 0 || signal.aborted) return;
    const { offsetHeight, clientHeight, scrollHeight } = element;
    const row = drawn.at(-1)!.offsetHeight;
    element.style.height = `${offsetHeight - clientHeight + scrollHeight + more * row}px`;
    tellRoom();
    isTold = true;
    const { drafts: same } = api.getSnapshot();
    if (same !== undefined && isFilled()) internalOf(api)._setDrafts(same);
  };
  /** What `isNear` compares with. Read once for all the rows of a commit: it needs the layout. */
  let nearby: { readonly from: number; readonly to: number } | undefined;
  const listening = new AbortController();
  const { signal } = listening;
  const onScroll = (event: Event): void => {
    const list = viewport();
    if (list !== null && (event.target === element || event.target === list)) {
      align(list);
      // The band may not go as far as the list.
      if (event.target === element && differ(element.scrollLeft, list.scrollLeft)) {
        list.scrollLeft = element.scrollLeft;
      }
    }
    if (tip.hasAttribute("data-visible")) explain();
  };
  grid.addEventListener("scroll", onScroll, { capture: true, signal });
  // A `<select>` has no text to copy: the grid would copy its own cell.
  element.addEventListener("copy", (event) => event.stopPropagation(), { signal });
  /**
   * The pinned panes lie over the fields, and a browser takes a field below one for visible: it is scrolled
   * out from under it. Not by `scroll-padding`: Firefox leaves that out of account here.
   */
  const reveal = (): void => {
    const field = activeElementOf(grid);
    if (field === null || !element.contains(field) || field.closest(".bmesh-pane")) return;
    const box = field.getBoundingClientRect();
    const view = element.getBoundingClientRect();
    let { left, right } = view;
    for (const pane of field.closest(`[${DRAFT}]`)?.querySelectorAll(".bmesh-pane") ?? []) {
      const at = pane.getBoundingClientRect();
      if (at.width === 0) continue;
      if (at.left - view.left < view.right - at.right) left = Math.max(left, at.right);
      else right = Math.min(right, at.left);
    }
    // A field that is wider than the room shows its beginning.
    const isRtl = doc.defaultView!.getComputedStyle(element).direction === "rtl";
    const [before, after] = [box.left - left, box.right - right];
    const first = isRtl ? after > 0 : before < 0;
    const by = first ? (isRtl ? after : before) : isRtl ? Math.min(before, 0) : Math.max(after, 0);
    if (Math.abs(by) >= 1) element.scrollLeft += by;
  };
  const onFocus = (): void => queueMicrotask(explain);
  /** At once, and after the browser has scrolled the field into view in its own way. */
  const onArrive = (): void => {
    reveal();
    doc.defaultView!.requestAnimationFrame(reveal);
  };
  element.addEventListener("focusin", onArrive, { signal });
  element.addEventListener("focusin", onFocus, { signal });
  element.addEventListener("focusout", onFocus, { signal });
  /** The user went elsewhere, perhaps to nothing: only a field that was taken away is replaced. */
  const onLeave = (event: Event): void => {
    const field = event.target as Element;
    queueMicrotask(() => {
      if (field.isConnected && !element.contains(activeElementOf(grid))) last = undefined;
    });
  };
  element.addEventListener("focusout", onLeave, { signal });
  listenAround(grid, "scroll", onFocus, signal);
  /** The user did something else: a field that is still to be drawn does not take the focus back. */
  const onAct = (event: Event): void => {
    // Other keys are for that field: they came before it was drawn.
    if (event.type === "pointerdown" || (event as KeyboardEvent).key === "Tab") wanted = undefined;
  };
  for (const type of ["pointerdown", "keydown"]) {
    doc.addEventListener(type, onAct, { capture: true, signal });
  }
  const waiting = new Map<Element, () => void>();
  const near =
    typeof IntersectionObserver === "undefined"
      ? undefined
      : new IntersectionObserver(
          (entries) => {
            for (const { target, isIntersecting } of entries) {
              const callback = isIntersecting ? waiting.get(target) : undefined;
              if (callback === undefined) continue;
              near!.unobserve(target);
              waiting.delete(target);
              callback();
            }
          },
          { root: element, rootMargin: `${NEAR}px 0px` },
        );
  const resize =
    typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(() => fit());

  return {
    element,
    show(isShown) {
      if (isShown === element.isConnected) return;
      if (isShown) {
        const header = grid.querySelector(":scope > .bmesh-header");
        if (header) header.after(element);
        else grid.prepend(element);
        resize?.observe(grid);
        resize?.observe(element);
        fit();
        tryFocus();
        return;
      }
      resize?.disconnect();
      element.remove();
      checkRoom();
      bandAt = 0; // out of the page it has no offset, and its next rows settle before it is back
      rescue();
    },
    focus(target) {
      wanted = target;
      tryFocus();
    },
    focused(target) {
      const index = rows().findIndex((row) => row.getAttribute(DRAFT) === target.draftId);
      last = { target, index };
      wanted = undefined;
    },
    created(rowIds, draftIds) {
      born = { rowIds, draftIds };
    },
    settle() {
      nearby = undefined;
      fit();
      checkRoom();
      if (!tryFocus()) rescue();
    },
    drawn: tryFocus,
    count(now) {
      if (now === drafts) return; // each key comes here
      drafts = now;
      // Once for all that a task adds. The drafts of the store are heard of here before React hears of them,
      // so this comes before its commit.
      if (!isAsked) queueMicrotask(takeRoom);
      isAsked = true;
    },
    isNear(number) {
      if (nearby === undefined) {
        const { scrollTop } = element;
        nearby = { from: scrollTop - NEAR, to: scrollTop + highest() + NEAR };
      }
      const { rowHeight } = api.getSnapshot().viewport;
      const top = (number - 1) * rowHeight;
      return top + rowHeight > nearby.from && top < nearby.to;
    },
    leave,
    whenNear(row, callback) {
      if (near === undefined) {
        callback();
        return () => {};
      }
      waiting.set(row, callback);
      near.observe(row);
      return () => {
        near.unobserve(row);
        waiting.delete(row);
      };
    },
    explain,
    dispose() {
      listening.abort(); // every listener
      resize?.disconnect();
      near?.disconnect();
      element.remove();
    },
  };
};
