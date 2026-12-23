/**
 * Puts the editor and the marks of unsaved cells into the grid's cells. The cells belong to
 * `@bmesh/react`, which does not know about editing: their elements come and go with scrolling,
 * sorting and refreshes. So the editor lives in one element of its own that is moved into the cell
 * whenever the cell is there, and keeps its text while it is not (E-79). A mark is made again.
 *
 * Every added element comes after what the cell shows already (before it in a chevron cell, whose
 * last element is the row's text): the grid keeps writing its own nodes and never sees these.
 */
import { editSeamsOf, type GridApi } from "@bmesh/core";
import type { CellMark, EditSession, OpenCellEditor } from "../cell/cell-session";

const EDIT = "data-bmesh-edit";
const PARKED = "data-bmesh-edit-parked";
export const EDITOR_ATTR = "data-bmesh-editor";
const FOCUSABLE = "input,select,textarea,button,[tabindex],[contenteditable='true']";

export interface CellTarget {
  readonly rowId: string;
  readonly columnId: string;
}

export interface CellSurface<TRow> {
  show(editor: OpenCellEditor<TRow> | undefined, marks: readonly CellMark[]): void;
  focusCell(target: CellTarget): void;
  /** The focus is in the grid. */
  hasFocus(): boolean;
  /** Focuses the editor's control. */
  focusEditor(): void;
  /** Focuses the cell of the grid that Tab would go to. */
  focusGrid(): void;
  /**
   * Why the editor loses the focus: the user pressed something else, only a scrollbar, or it was not
   * the user at all (the app moved the focus).
   */
  leaving(): "user" | "scrollbar" | "app";
  dispose(): void;
}

export interface CellSurfaceOptions<TRow> {
  readonly api: GridApi<TRow>;
  readonly grid: HTMLElement;
  readonly session: EditSession<TRow>;
  /** The element that React renders the editor into. */
  readonly host: HTMLElement;
  /** The error or hint of the open editor. */
  readonly alert: HTMLElement;
  /** The message of the failed cell under the focus or the pointer. */
  readonly tip: HTMLElement;
  /** The list of what is not saved and not on screen, while there is one. */
  readonly notice: () => HTMLElement | null;
}

const quote = (value: string): string => value.replace(/["\\]/g, "\\$&").replace(/\n/g, "\\a ");

interface MountedMark {
  readonly cell: HTMLElement;
  readonly element: HTMLElement;
  mark: CellMark;
}

export const createCellSurface = <TRow>(options: CellSurfaceOptions<TRow>): CellSurface<TRow> => {
  const { api, grid, session, host, alert, tip, notice } = options;
  const { ownerDocument: doc } = grid;
  const seams = editSeamsOf(api);
  const mounted = new Map<string, MountedMark>();
  let editor: OpenCellEditor<TRow> | undefined;
  let marks: readonly CellMark[] = [];
  let editorCell: HTMLElement | undefined;
  /** The editor just opened and has not had the focus yet. */
  let isNew = false;
  /** It has not been on its cell yet. */
  let isPlaced = true;
  let tipFor: CellTarget | undefined;
  let observing = false;

  const rowOf = (rowId: string): HTMLElement | undefined => {
    for (const row of grid.querySelectorAll<HTMLElement>(`[data-bmesh-row-id="${quote(rowId)}"]`)) {
      if (row.closest("[data-bmesh-root]") === grid) return row; // not a grid inside a detail row
    }
    return undefined;
  };
  const cellOf = ({ rowId, columnId }: CellTarget): HTMLElement | undefined => {
    const row = rowOf(rowId);
    const cells = row?.querySelectorAll<HTMLElement>(`[data-bmesh-column-id="${quote(columnId)}"]`);
    for (const cell of cells ?? []) if (cell.closest("[data-bmesh-row-id]") === row) return cell;
    return undefined;
  };
  const targetOf = (event: Event): (CellTarget & { readonly cell: HTMLElement }) | undefined => {
    const element = event.target as Element | null;
    const cell = element?.closest<HTMLElement>("[data-bmesh-column-id]");
    const row = cell?.closest<HTMLElement>("[data-bmesh-row-id]");
    if (!cell || !row || row.closest("[data-bmesh-root]") !== grid) return undefined;
    return {
      cell,
      rowId: row.getAttribute("data-bmesh-row-id")!,
      columnId: cell.getAttribute("data-bmesh-column-id")!,
    };
  };
  const insert = (cell: HTMLElement, element: HTMLElement): void => {
    if (cell.classList.contains("bmesh-tree-cell")) cell.prepend(element);
    else cell.append(element);
  };

  const markOf = ({ rowId, columnId }: CellTarget): CellMark | undefined =>
    marks.find((mark) => mark.rowId === rowId && mark.columnId === columnId);

  // ── Messages: outside the cell, which clips what is in it ──

  const placeMessage = (element: HTMLElement, cell: HTMLElement | undefined, text = ""): void => {
    const content = element.firstElementChild as HTMLElement;
    if (content.textContent !== text) content.textContent = text;
    const box = cell?.isConnected === true ? cell.getBoundingClientRect() : undefined;
    const area = grid.getBoundingClientRect();
    const isVisible =
      box !== undefined && text !== "" && box.bottom >= area.top && box.top <= area.bottom;
    element.toggleAttribute("data-visible", isVisible);
    if (!isVisible) {
      if (element.hasAttribute("popover") && element.matches(":popover-open"))
        element.hidePopover();
      return;
    }
    // The top layer, where nothing clips it; browsers without it get a fixed element.
    if (typeof element.showPopover === "function" && !element.matches(":popover-open")) {
      element.showPopover();
    }
    const { innerWidth, innerHeight } = doc.defaultView!;
    const { width, height } = element.getBoundingClientRect();
    const below = box.bottom + 2 + height <= innerHeight;
    element.style.top = `${below ? box.bottom + 2 : Math.max(0, box.top - 2 - height)}px`;
    element.style.left = `${Math.max(0, Math.min(box.left, innerWidth - width))}px`;
  };
  /** In the corner of the part of the grid that is on screen: a grid can be taller than the page. */
  const placeNotice = (): void => {
    const element = notice();
    if (element === null) return;
    if (typeof element.showPopover === "function" && !element.matches(":popover-open")) {
      element.showPopover();
    }
    const { innerWidth, innerHeight } = doc.defaultView!;
    const area = grid.getBoundingClientRect();
    element.style.bottom = `${Math.max(0, innerHeight - area.bottom) + 8}px`;
    element.style.right = `${Math.max(0, innerWidth - area.right) + 8}px`;
  };
  const placeMessages = (): void => {
    placeNotice();
    placeMessage(alert, editorCell, editor?.error ?? editor?.hint);
    const marked = tipFor === undefined || editor !== undefined ? undefined : markOf(tipFor);
    placeMessage(tip, tipFor && cellOf(tipFor), marked?.message);
  };

  // ── Cells ──

  const focusEditor = (): void => {
    const control =
      host.querySelector<HTMLElement>(`[id^="bmesh-edit-"]`) ??
      host.querySelector<HTMLElement>(FOCUSABLE);
    if (control === null || !host.isConnected) return;
    control.focus({ preventScroll: true });
    if (!isNew) return;
    isNew = false;
    // A line is replaced by what is typed; a longer text is added to.
    const isText = control instanceof doc.defaultView!.HTMLTextAreaElement;
    if (!isText && !(control instanceof doc.defaultView!.HTMLInputElement)) return;
    if (isText || editor?.trigger === "type") {
      control.setSelectionRange(control.value.length, control.value.length);
    } else control.select();
  };
  const leaveCell = (): void => {
    if (editorCell === undefined) return;
    if (editorCell.getAttribute(EDIT) === "editing") editorCell.removeAttribute(EDIT);
    editorCell = undefined;
  };

  /** Scrolls a main-pane column that is not mounted, or is under a pinned pane, into view. */
  const revealColumn = (columnId: string): void => {
    const viewport = grid.querySelector<HTMLElement>(".bmesh-viewport");
    const { visibleStart, visibleMain, visibleEnd, widths } = api.getSnapshot().columnLayout;
    const at = visibleMain.findIndex(({ id }) => id === columnId);
    if (viewport === null || at < 0) return;
    const sum = (columns: readonly { readonly id: string }[]): number =>
      columns.reduce((total, { id }) => total + (widths[id] ?? 0), 0);
    const start = sum(visibleMain.slice(0, at));
    const end = start + (widths[columnId] ?? 0);
    const space = viewport.clientWidth - sum(visibleStart) - sum(visibleEnd);
    const from = Math.abs(viewport.scrollLeft);
    const to = start < from || space <= 0 ? start : end > from + space ? end - space : from;
    if (to === from) return;
    const isRtl = doc.defaultView!.getComputedStyle(viewport).direction === "rtl";
    viewport.scrollLeft = isRtl ? -to : to;
  };

  const placeEditor = (): void => {
    if (editor === undefined) {
      leaveCell();
      host.remove();
      return;
    }
    const cell = cellOf(editor);
    if (cell === undefined) {
      leaveCell(); // scrolled away: the host keeps the text
      // Or its row is still to be drawn. The keys that come before that are for this editor.
      // Next to the grid: the grid moves a focus that it finds outside its cells.
      const beside = grid.parentElement ?? grid;
      if (isNew) {
        host.setAttribute(PARKED, "");
        if (host.parentElement !== beside) beside.append(host);
        focusEditor();
      }
      return;
    }
    if (cell !== editorCell) leaveCell();
    editorCell = cell;
    if (cell.getAttribute(EDIT) !== "editing") cell.setAttribute(EDIT, "editing");
    const moved = host.parentElement !== cell;
    const typing = host.contains(doc.activeElement) ? doc.activeElement : null;
    const { selectionStart: from, selectionEnd: to } = (typing ?? {}) as HTMLInputElement;
    if (moved) {
      host.removeAttribute(PARKED);
      insert(cell, host);
    }
    const active = doc.activeElement;
    if (!isPlaced) cell.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    isPlaced = true;
    // The focus fell to the page or to the cell while the editor was away.
    if (isNew || (moved && (active === null || active === doc.body || active === cell))) {
      focusEditor();
      // The caret stays where it was when only the place of the editor changed.
      if (typeof from === "number") (typing as HTMLInputElement).setSelectionRange(from, to);
    }
  };

  const clearMark = (key: string, { cell, element }: MountedMark): void => {
    mounted.delete(key);
    element.remove();
    if (cell.getAttribute(EDIT) !== "editing") cell.removeAttribute(EDIT);
    for (const name of ["aria-busy", "aria-invalid", "aria-label"]) cell.removeAttribute(name);
  };
  const placeMarks = (): void => {
    const wanted = new Map(marks.map((mark) => [`${mark.rowId}\u0000${mark.columnId}`, mark]));
    for (const [key, entry] of mounted) {
      const mark = wanted.get(key);
      const cell = mark && cellOf(mark);
      if (cell !== entry.cell || entry.element.parentElement !== cell) clearMark(key, entry);
    }
    for (const [key, mark] of wanted) {
      let entry = mounted.get(key);
      if (entry?.mark === mark) continue;
      const cell = entry?.cell ?? cellOf(mark);
      if (cell === undefined) continue;
      if (entry === undefined) {
        const element = doc.createElement("div");
        element.className = "bmesh-edit-mark";
        element.append(doc.createElement("span"), doc.createElement("span"));
        element.lastElementChild!.className = "bmesh-edit-icon";
        element.setAttribute("aria-hidden", "true"); // the cell's label says it all
        entry = { cell, element, mark };
        mounted.set(key, entry);
        insert(cell, element);
      }
      entry.mark = mark;
      entry.element.firstElementChild!.textContent = mark.text;
      cell.setAttribute(EDIT, mark.phase);
      cell.setAttribute("aria-label", mark.label);
      cell.toggleAttribute("aria-busy", false);
      cell.toggleAttribute("aria-invalid", false);
      if (mark.phase === "error") cell.setAttribute("aria-invalid", "true");
      if (mark.phase === "saving" || mark.phase === "unknown")
        cell.setAttribute("aria-busy", "true");
    }
  };

  const place = (): void => {
    placeMarks();
    placeEditor();
    placeMessages();
  };
  const observer = new doc.defaultView!.MutationObserver(place);
  const observe = (): void => {
    const needed = editor !== undefined || marks.length > 0;
    if (needed === observing) return;
    observing = needed;
    if (needed) observer.observe(grid, { childList: true, subtree: true });
    else observer.disconnect();
  };

  // ── Leaving the editor ──

  let pressed: "user" | "scrollbar" | undefined;
  /**
   * A press moves the focus right after `mousedown`, in the same task; a touch has one too. Whatever
   * moves it later is not this press: a release is not always heard, so nothing waits for one.
   */
  const onPress = (event: MouseEvent): void => {
    const element = event.target as HTMLElement;
    pressed = undefined;
    if (element.closest(`[${EDITOR_ATTR}]`)) return;
    // From the edge of the content: right to left the scrollbar is on the left.
    const box = element.getBoundingClientRect();
    const x = event.clientX - box.left - element.clientLeft;
    const y = event.clientY - box.top - element.clientTop;
    const isBar =
      element.clientWidth > 0 &&
      (x < 0 || x >= element.clientWidth || y >= element.clientHeight) &&
      /(auto|scroll)/.test(doc.defaultView!.getComputedStyle(element).overflow);
    pressed = isBar ? "scrollbar" : "user";
    setTimeout(onPressed, 0);
  };
  const onPressed = (): void => {
    pressed = undefined;
  };
  /** The user sees the cell of the editor, or a part of it. */
  const isInView = (): boolean => {
    const cell = editor && cellOf(editor);
    const area = (grid.querySelector(".bmesh-viewport") ?? grid).getBoundingClientRect();
    if (cell === undefined || area.height === 0) return cell !== undefined; // a page without a layout
    const head = grid.querySelector('[role="columnheader"]')?.getBoundingClientRect();
    const box = cell.getBoundingClientRect();
    return (
      box.bottom > Math.max(area.top, head?.bottom ?? 0) &&
      box.top < area.bottom &&
      box.right > area.left &&
      box.left < area.right
    );
  };
  /** Nobody sends what they do not see: an editor that was scrolled away becomes a draft. */
  const leaving = (): "user" | "scrollbar" | "app" =>
    pressed === "user" && !isInView() ? "app" : (pressed ?? "app");
  const leave = (): void => {
    if (leaving() === "user") void session.commit("blur");
    else if (leaving() === "app") session.park();
  };

  let isCopying = false;
  /**
   * The grid copies its own values. For a marked cell the copy has to be what is on screen, so the grid
   * handles the event inside this call, and the formatter is its own again when the call returns.
   */
  const onCopy = (event: Event): void => {
    const target = event.target as Element;
    if (isCopying || marks.length === 0 || target.closest(`[${EDITOR_ATTR}]`)) return;
    event.stopImmediatePropagation();
    const { getFormattedCellValue } = api;
    const again = new (event.constructor as typeof Event)(event.type, event);
    isCopying = true;
    api.getFormattedCellValue = (rowId, columnId) =>
      session.getMarkedText(rowId, columnId) ?? getFormattedCellValue(rowId, columnId);
    try {
      if (!target.dispatchEvent(again)) event.preventDefault();
    } finally {
      api.getFormattedCellValue = getFormattedCellValue;
      isCopying = false;
    }
  };

  // ── Keys and pointer of the cells themselves ──

  const onKeyDown = (event: KeyboardEvent): void => {
    const element = event.target as Element;
    if (event.isComposing || element.closest(`[${EDITOR_ATTR}]`)) return;
    if (event.key.toLowerCase() === "c" && (event.ctrlKey || event.metaKey)) {
      onCopy(event);
      return;
    }
    const target = targetOf(event);
    if (target === undefined) return;
    const { cell, rowId, columnId } = target;
    const consume = (): void => {
      event.preventDefault();
      event.stopPropagation();
    };
    if (event.key === "Escape") {
      // Before the grid clears a range and before a dialog around the grid closes (E-76, E-80).
      if (session.discard(rowId, columnId)) consume();
      return;
    }
    if (event.key === "F2") {
      // The grid only starts what can be edited; a locked cell answers with `editRejected` (E-82).
      if (seams.rejectReason(rowId, columnId) !== "row-locked") return;
      consume();
      seams.activate(rowId, columnId, "f2");
      return;
    }
    if (element !== cell || event.ctrlKey || event.metaKey || event.altKey) return;
    const trigger =
      event.key === "Delete"
        ? "delete"
        : event.key.length === 1 && event.key !== " "
          ? "type"
          : undefined;
    if (trigger === undefined || !session.editTriggers.includes(trigger)) return;
    if (!seams.canEdit(rowId, columnId)) return;
    consume();
    seams.activate(rowId, columnId, trigger, trigger === "type" ? event.key : undefined);
  };
  const onDoubleClick = (event: MouseEvent): void => {
    const target = targetOf(event);
    if (target === undefined || (event.target as Element).closest(`[${EDITOR_ATTR}]`)) return;
    if (seams.rejectReason(target.rowId, target.columnId) !== "row-locked") return;
    seams.activate(target.rowId, target.columnId, "dblclick");
  };
  const onFocusIn = (event: FocusEvent): void => {
    const target = targetOf(event);
    if (target === undefined) return;
    // Not when it has just closed: this is the focus going back to the cell.
    if (target.cell === editorCell && session.getView().editor !== undefined) {
      if (event.target === editorCell) focusEditor();
      return;
    }
    // Said when the cell is read, so a scroll does not ask the gate for every cell it mounts.
    const isReadOnly = !seams.canEdit(target.rowId, target.columnId);
    if (isReadOnly) target.cell.setAttribute("aria-readonly", "true");
    else target.cell.removeAttribute("aria-readonly");
    tipFor = target;
    placeMessages();
  };
  /** An editor that is scrolled out of the document gets no blur: any new focus leaves it. */
  const onPageFocusIn = (event: FocusEvent): void => {
    if (editor === undefined) return;
    const element = event.target as Element;
    if (element.closest(`[${EDITOR_ATTR}]`)) return;
    const target = targetOf(event);
    if (target?.rowId === editor.rowId && target.columnId === editor.columnId) return;
    if (element.contains(rowOf(editor.rowId) ?? null)) return; // its own row, or around it
    leave();
  };
  const onPointerOver = (event: PointerEvent): void => {
    const target = targetOf(event);
    if (target === undefined || markOf(target)?.message === undefined) {
      if (tipFor && !cellOf(tipFor)?.contains(doc.activeElement)) {
        tipFor = undefined;
        placeMessages();
      }
      return;
    }
    if (tipFor?.rowId === target.rowId && tipFor.columnId === target.columnId) return;
    tipFor = target;
    placeMessages();
  };
  const onFocusOut = (): void => {
    if (tipFor === undefined) return;
    tipFor = undefined;
    placeMessages();
  };

  const view = doc.defaultView!;
  const listeners: [EventTarget, string, EventListener][] = [
    [grid, "keydown", onKeyDown as EventListener],
    [grid, "dblclick", onDoubleClick as EventListener],
    [grid, "focusin", onFocusIn as EventListener],
    [grid, "focusout", onFocusOut],
    [grid, "pointerover", onPointerOver as EventListener],
    [grid, "copy", onCopy],
    [doc, "mousedown", onPress as EventListener],
    [doc, "keydown", onPressed],
    [doc, "focusin", onPageFocusIn as EventListener],
    [view, "scroll", placeMessages],
    [view, "resize", placeMessages],
  ];
  for (const [target, type, listener] of listeners) target.addEventListener(type, listener, true);

  return {
    show(nextEditor, nextMarks) {
      const opened = nextEditor !== undefined && nextEditor.id !== editor?.id;
      editor = nextEditor;
      marks = nextMarks;
      if (opened) {
        isNew = true;
        isPlaced = false;
        revealColumn(editor!.columnId);
      }
      observe();
      place();
    },
    hasFocus: () => grid.contains(doc.activeElement),
    focusCell(target) {
      const cell = cellOf(target);
      if (cell === undefined) return;
      if (!cell.hasAttribute("tabindex")) cell.tabIndex = -1;
      cell.focus({ preventScroll: true });
    },
    focusEditor,
    focusGrid: () => (grid.querySelector<HTMLElement>('[tabindex="0"]') ?? grid).focus(),
    leaving,
    dispose() {
      observer.disconnect();
      for (const [target, type, listener] of listeners) {
        target.removeEventListener(type, listener, true);
      }
      for (const [key, entry] of mounted) clearMark(key, entry);
      leaveCell();
      host.remove();
    },
  };
};
