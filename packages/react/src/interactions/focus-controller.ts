/**
 * Roving focus (master plan §8.20, INV-12, D-35). The Grid element is one tab stop: exactly one
 * element inside it has `tabIndex=0` (the active cell, initially the first header cell); every
 * other cell and nested control is `tabIndex=-1`. The controller writes `tabIndex` and focus
 * imperatively, so a focus move costs 0 React renders. Elements are looked up on demand and never
 * cached (RK-5).
 */
import type { FocusTarget } from "./keyboard-map";
import { cssEscape } from "./css-escape";

export interface FocusController {
  active(): FocusTarget | undefined;
  moveTo(
    target: FocusTarget,
    options?: { readonly scroll?: boolean; readonly focus?: boolean },
  ): boolean;
  /**
   * INV-12: same row id, else the collapsed group that hides it, else the same index clamped, else
   * the first header cell.
   */
  restoreAfterStructureChange(): void;
}

export interface FocusControllerRuntime extends FocusController {
  attach(grid: HTMLElement | null): void;
  grid(): HTMLElement | null;
  elementOf(target: FocusTarget): HTMLElement | null;
  /** Adopts a focused element (focusin / click) as the active stop; returns its target. */
  adopt(element: Element): FocusTarget | undefined;
  /** Makes sure one element holds `tabIndex=0` and nested controls are `-1`. */
  ensureTabStop(): void;
  /** Whether focus is currently inside the grid. */
  hasFocus(): boolean;
  enterWidget(): boolean;
  exitWidget(): void;
  inWidget(): boolean;
  /** Forces nested controls of newly mounted rows to `tabIndex=-1` (keeps one stop). */
  sweepNested(roots?: Iterable<Node>): void;
  /** Runs `task` now, or right after the `focus()` call of a running move. */
  afterFocus(task: () => void): void;
  /** Marks an off-window move in flight (the target mounts after a fetch). */
  setAwaiting(value: boolean): void;
  isAwaiting(): boolean;
}

/** Focusable descendants that the roving model forces to `tabIndex=-1` (§8.20). */
export const NESTED_FOCUSABLE =
  'a[href],button,input,select,textarea,[tabindex]:not([tabindex="-1"]),[contenteditable="true"]';

const HEADER_CELL = '[role="columnheader"][data-bmesh-column-id]';
const CONTROL_CELL = "[data-bmesh-state]:not([data-bmesh-state='loading']) [data-bmesh-state-cell]";

export interface FocusControllerDeps {
  /** Body rows in roving order: their ids (data/group/child rows). */
  readonly rowIds: () => readonly string[];
  /** Visible column ids in visual order. */
  readonly columnIds: () => readonly string[];
  /** Notifies the grid state of a body-cell focus (api.focusCell); `hasFocus`: DOM focus is there. */
  readonly onCellFocus?: (rowId: string, columnId: string, hasFocus: boolean) => void;
  /** The collapsed group on display that hides a row, if that is why the row is gone. */
  readonly collapsedInto?: (rowId: string) => string | undefined;
  /** Rows of the window are still loading: a missing row may be among them. */
  readonly loading?: () => boolean;
  /** Scrolls an off-window row in (api.scrollToRow). */
  readonly scrollToRow?: (rowId: string) => void;
}

const groupCellOf = (row: HTMLElement): HTMLElement | null => {
  const first = row.firstElementChild as HTMLElement | null;
  return first?.hasAttribute(GROUP_CELL) ? first : null;
};

const rowElementIn = (grid: HTMLElement, rowId: string): HTMLElement | null =>
  grid.querySelector<HTMLElement>(`[data-bmesh-row-id="${cssEscape(rowId)}"]`);

/** The label cell of a group row: it stands for every column that has no cell of its own. */
const GROUP_CELL = "data-bmesh-group-cell";
/** A group's chevron acts for its cell: focus on it is not widget mode. */
export const GROUP_TOGGLE = "[data-bmesh-group-toggle]";

const cellIn = (row: HTMLElement, columnId: string): HTMLElement | null => {
  for (const cell of row.querySelectorAll<HTMLElement>(
    `[data-bmesh-column-id="${cssEscape(columnId)}"]`,
  )) {
    if (cell.closest("[data-bmesh-row-id]") === row) return cell;
  }
  return groupCellOf(row);
};

export const targetsEqual = (a: FocusTarget | undefined, b: FocusTarget | undefined): boolean => {
  if (a === undefined || b === undefined) return a === b;
  if (a.kind !== b.kind) return false;
  if (a.kind === "header" && b.kind === "header") return a.columnId === b.columnId;
  if (a.kind === "cell" && b.kind === "cell")
    return a.rowId === b.rowId && a.columnId === b.columnId;
  if (a.kind === "control-row" && b.kind === "control-row") return a.rowKey === b.rowKey;
  return false;
};

/** The focus target an element stands for (a cell, header cell or control cell), if any. */
export const targetOfElement = (
  element: Element,
): { target: FocusTarget; cell: HTMLElement } | undefined => {
  const control = element.closest<HTMLElement>("[data-bmesh-state-cell]");
  if (control !== null) {
    const row = control.closest<HTMLElement>("[data-bmesh-state]");
    const key = row?.getAttribute("data-bmesh-state");
    if (key && key !== "loading")
      return { target: { kind: "control-row", rowKey: key }, cell: control };
  }
  const header = element.closest<HTMLElement>(HEADER_CELL);
  if (header !== null) {
    const columnId = header.getAttribute("data-bmesh-column-id") ?? "";
    return { target: { kind: "header", columnId }, cell: header };
  }
  const own = element.closest<HTMLElement>("[data-bmesh-column-id]");
  const row = (own ?? element).closest<HTMLElement>("[data-bmesh-row-id]");
  // The space between a group row's cells belongs to its label cell.
  const cell = own ?? (row === null ? null : groupCellOf(row));
  if (cell !== null && row !== null && row.contains(cell)) {
    return {
      target: {
        kind: "cell",
        rowId: row.getAttribute("data-bmesh-row-id") ?? "",
        columnId: cell.getAttribute("data-bmesh-column-id") ?? "",
      },
      cell,
    };
  }
  return undefined;
};

export const createFocusController = (deps: FocusControllerDeps): FocusControllerRuntime => {
  let gridElement: HTMLElement | null = null;
  let current: FocusTarget | undefined;
  let stop: HTMLElement | null = null;
  let lastRowIndex = 0;
  let lastColumnId: string | undefined;
  let widget = false;
  /** A move to a cell that is not mounted yet (scrolled in, loading). */
  let awaiting = false;
  /** Tasks of the listeners of a running `focus()` call. */
  let held: (() => void)[] | undefined;

  const elementOf = (target: FocusTarget): HTMLElement | null => {
    const grid = gridElement;
    if (grid === null) return null;
    switch (target.kind) {
      case "header":
        return grid.querySelector<HTMLElement>(
          `[role="columnheader"][data-bmesh-column-id="${cssEscape(target.columnId)}"]`,
        );
      case "control-row":
        return grid.querySelector<HTMLElement>(
          `[data-bmesh-state="${cssEscape(target.rowKey)}"] [data-bmesh-state-cell]`,
        );
      case "cell": {
        // A key asks for the active cell several times: only the others are looked up.
        if (
          stop?.getAttribute("data-bmesh-column-id") === target.columnId &&
          stop.closest("[data-bmesh-row-id]")?.getAttribute("data-bmesh-row-id") === target.rowId &&
          grid.contains(stop)
        ) {
          return stop;
        }
        const row = rowElementIn(grid, target.rowId);
        return row === null ? null : cellIn(row, target.columnId);
      }
    }
  };

  const forceNested = (root: HTMLElement): void => {
    for (const element of root.querySelectorAll<HTMLElement>(NESTED_FOCUSABLE)) {
      if (element === stop) continue;
      // Roving cells themselves carry -1 already; nested controls are forced to -1.
      if (element.tabIndex !== -1) element.tabIndex = -1;
    }
  };

  // True after a full sweep while the stop and the DOM stayed put: a publication that changed no
  // DOM (a horizontal scroll frame) then skips the two whole-grid queries (PF-VS h-scroll trace).
  // Added subtrees are swept by the observer, which clears it.
  let swept = false;

  const setStop = (element: HTMLElement): void => {
    if (stop !== element) swept = false;
    if (stop !== null && stop !== element && stop.isConnected) stop.tabIndex = -1;
    stop = element;
    if (element.tabIndex !== 0) element.tabIndex = 0;
  };

  const firstHeader = (): HTMLElement | null =>
    gridElement?.querySelector<HTMLElement>(HEADER_CELL) ?? null;

  const remember = (target: FocusTarget): void => {
    current = target;
    if (target.kind === "cell") {
      lastColumnId = target.columnId;
      const index = deps.rowIds().indexOf(target.rowId);
      if (index >= 0) lastRowIndex = index;
    } else if (target.kind === "header") {
      lastColumnId = target.columnId;
    }
  };

  const hasFocus = (): boolean => {
    const active = gridElement?.ownerDocument.activeElement ?? null;
    return active !== null && gridElement !== null && gridElement.contains(active);
  };

  const moveTo: FocusController["moveTo"] = (target, options = {}) => {
    let element = elementOf(target);
    if (element === null && target.kind === "cell") {
      // Off-window: scroll it in; the pending focus intent focuses it once mounted.
      if (gridElement !== null) deps.scrollToRow?.(target.rowId);
      deps.onCellFocus?.(target.rowId, target.columnId, false);
      remember(target);
      awaiting = gridElement !== null;
      return false;
    }
    if (element === null) return false;
    widget = false;
    awaiting = false;
    remember(target);
    // The browser computes style and layout inside both calls. They come before the row composer
    // writes the new state (`held`), so there is next to nothing to compute: the frame does it once.
    if (options.focus !== false) {
      if (options.scroll !== false && typeof element.scrollIntoView === "function") {
        element.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
      setStop(element);
      // An app listener may move the focus on from inside the call: the outer move runs all tasks, in
      // the order of the events.
      const isOuter = held === undefined;
      const tasks = (held ??= []);
      try {
        element.focus({ preventScroll: true });
      } finally {
        if (isOuter) held = undefined;
      }
      if (isOuter) for (const task of tasks) task();
    } else setStop(element);
    if (target.kind === "cell" && targetsEqual(current, target)) {
      const hasFocus = element.ownerDocument.activeElement === element;
      deps.onCellFocus?.(target.rowId, target.columnId, hasFocus);
    }
    return true;
  };

  const fallbackTarget = (): FocusTarget | undefined => {
    const rowIds = deps.rowIds();
    const columnIds = deps.columnIds();
    const columnId =
      lastColumnId !== undefined && columnIds.includes(lastColumnId) ? lastColumnId : columnIds[0];
    const group = current?.kind === "cell" ? deps.collapsedInto?.(current.rowId) : undefined;
    if (group !== undefined && columnId !== undefined) {
      return { kind: "cell", rowId: group, columnId };
    }
    if (current?.kind === "cell" && deps.loading?.()) return undefined;
    if (rowIds.length > 0 && columnId !== undefined) {
      const index = Math.min(Math.max(0, lastRowIndex), rowIds.length - 1);
      const rowId = rowIds[index];
      if (rowId !== undefined) return { kind: "cell", rowId, columnId };
    }
    const header = firstHeader();
    const headerId = header?.getAttribute("data-bmesh-column-id");
    return headerId ? { kind: "header", columnId: headerId } : undefined;
  };

  const ensureTabStop = (): void => {
    const grid = gridElement;
    if (grid === null) return;
    let element = current === undefined ? null : elementOf(current);
    if (swept && element !== null && element === stop && element.tabIndex === 0) return;
    swept = false;
    if (element === null) {
      // Not mounted (scrolled away, removed, or nothing focused yet): the first header cell
      // holds the stop so the Grid stays exactly one tab stop.
      element = firstHeader() ?? grid.querySelector<HTMLElement>(CONTROL_CELL);
      if (current === undefined && element !== null) {
        const adopted = targetOfElement(element);
        if (adopted) current = adopted.target;
      }
    }
    if (element === null) {
      // Headless grid without cells: the Grid element itself is the stop.
      if (grid.tabIndex !== 0) grid.tabIndex = 0;
      stop = grid;
      return;
    }
    if (stop === grid && grid !== element) grid.removeAttribute("tabindex");
    setStop(element);
    for (const other of grid.querySelectorAll<HTMLElement>('[tabindex="0"]')) {
      if (other !== element) other.tabIndex = -1;
    }
    forceNested(grid);
    swept = true;
  };

  return {
    attach(grid) {
      gridElement = grid;
      if (grid === null) {
        stop = null;
        return;
      }
      ensureTabStop();
    },
    grid: () => gridElement,
    active: () => current,
    moveTo,
    elementOf,
    adopt(element) {
      const resolved = targetOfElement(element);
      if (resolved === undefined) return undefined;
      // Focus landed on a nested control: widget mode inside that cell.
      widget =
        element !== resolved.cell &&
        resolved.cell.contains(element) &&
        element.closest(GROUP_TOGGLE) === null;
      let { target } = resolved;
      // A group's label cell spans columns: keep the column the user came from, so moving on
      // vertically returns to it.
      if (
        target.kind === "cell" &&
        resolved.cell.hasAttribute(GROUP_CELL) &&
        lastColumnId !== undefined &&
        deps.columnIds().includes(lastColumnId)
      ) {
        target = { ...target, columnId: lastColumnId };
      }
      remember(target);
      setStop(resolved.cell);
      return target;
    },
    ensureTabStop,
    hasFocus,
    restoreAfterStructureChange() {
      if (gridElement === null) return;
      const focused = hasFocus();
      // The column was hidden: its cell never mounts, so a move that waits for it would wait for ever.
      const columnIds = deps.columnIds();
      const [column] = columnIds;
      if (
        current?.kind === "cell" &&
        column !== undefined &&
        !columnIds.includes(current.columnId)
      ) {
        current = { ...current, columnId: column };
      }
      const element = current === undefined ? null : elementOf(current);
      if (element !== null) {
        // Only a keyboard move that waited for its row scrolls; a re-created element (a row that
        // moved into the retained slot after a wheel scroll) keeps the user's scroll position.
        const scrollIn = awaiting;
        awaiting = false;
        setStop(element);
        // Re-created element (same row id) or a target that just mounted (off-window move): DOM
        // focus follows the active target while the grid has focus, or if focus fell to <body>.
        const active = gridElement.ownerDocument.activeElement;
        const lost = active === null || active === gridElement.ownerDocument.body;
        if (lost || (focused && active !== null && !element.contains(active))) {
          element.focus({ preventScroll: true });
          if (scrollIn && typeof element.scrollIntoView === "function") {
            element.scrollIntoView({ block: "nearest", inline: "nearest" });
          }
        }
        return;
      }
      // An off-window move is still loading: keep the current stop until the target mounts.
      if (awaiting) return;
      const fallback = fallbackTarget();
      if (fallback === undefined) {
        ensureTabStop();
        return;
      }
      const active = gridElement.ownerDocument.activeElement;
      const lostFocus = active === null || active === gridElement.ownerDocument.body;
      moveTo(fallback, { focus: lostFocus, scroll: false });
    },
    enterWidget() {
      if (stop === null) return false;
      const control = Array.from(
        stop.querySelectorAll<HTMLElement>(
          NESTED_FOCUSABLE.replace(',[tabindex]:not([tabindex="-1"])', ",[tabindex]"),
        ),
      ).find(
        (element) =>
          element !== stop && !element.hasAttribute("disabled") && !element.matches(GROUP_TOGGLE),
      );
      if (control === undefined) return false;
      widget = true;
      control.focus();
      return true;
    },
    exitWidget() {
      widget = false;
      stop?.focus({ preventScroll: true });
    },
    inWidget: () => widget,
    sweepNested(roots) {
      if (gridElement === null) return;
      swept = false;
      if (roots === undefined) {
        forceNested(gridElement);
        return;
      }
      for (const root of roots) {
        if (!(root instanceof HTMLElement) || !gridElement.contains(root)) continue;
        if (root !== stop && root.matches(NESTED_FOCUSABLE) && root.tabIndex !== -1) {
          root.tabIndex = -1;
        }
        // Most added nodes are text cells: nothing nested to look for.
        if (root.firstElementChild !== null) forceNested(root);
      }
    },
    afterFocus(task) {
      if (held === undefined) task();
      else held.push(task);
    },
    setAwaiting(value) {
      awaiting = value;
    },
    isAwaiting: () => awaiting,
  };
};
