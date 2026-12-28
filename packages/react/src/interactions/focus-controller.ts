/**
 * Roving focus (master plan §8.20, INV-12, D-35). The Grid element is one tab stop: exactly one
 * element inside it has `tabIndex=0` (the active cell, initially the first header cell); every
 * other cell and nested control is `tabIndex=-1`. The controller writes `tabIndex` and focus
 * imperatively, so a focus move costs 0 React renders. Elements are looked up on demand and never
 * cached (RK-5).
 */
import { activeElementOf } from "@bmesh/core/internal";
import { showHeader } from "../components/horizontal-window";
import type { FocusTarget } from "./keyboard-map";
import { cssEscape } from "./css-escape";

export interface FocusController {
  active(): FocusTarget | undefined;
  moveTo(
    target: FocusTarget,
    options?: { readonly scroll?: boolean; readonly focus?: boolean },
  ): boolean;
  /**
   * INV-12, while the DOM focus is in the grid: same row id, else the collapsed group that hides it, else the same index clamped, else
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
  /** Whether focus is currently on a part of the grid: not in a detail row, which is the app's. */
  hasFocus(): boolean;
  enterWidget(): boolean;
  exitWidget(): void;
  /** Forces nested controls of newly mounted rows to `tabIndex=-1` (keeps one stop). */
  sweepNested(roots?: Iterable<Node>): void;
  /** Runs `task` now, or right after the `focus()` call of a running move. */
  afterFocus(task: () => void): void;
}

/** Controls in a cell, those with `tabIndex=-1` too. */
const NESTED = 'a[href],button,input,select,textarea,[contenteditable="true"],[tabindex]';
/** Focusable descendants that the roving model forces to `tabIndex=-1` (§8.20). */
export const NESTED_FOCUSABLE = `${NESTED}:not([tabindex="-1"])`;
/** Items that are being created: their fields are tab stops of their own, and keep the focus. */
const DRAFTS = ".bmesh-drafts";
/** What an app draws in a detail row. */
export const DETAIL = ".bmesh-detail-content";

/** The menu of the row actions, which is there only while it is open. */
export const ROW_MENU = ".bmesh-actions-kebab-menu";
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
  /** Which rows are drawn: the index of the first one. */
  readonly windowStart?: () => number;
  /** The first row that can be seen. */
  readonly firstInView?: () => string | undefined;
  /** Moves to a cell that is not drawn yet. */
  readonly goTo?: (rowId: string, columnId: string) => void;
}

const groupCellOf = (row: HTMLElement): HTMLElement | null => {
  const first = row.firstElementChild as HTMLElement | null;
  return first?.hasAttribute(GROUP_CELL) ? first : null;
};

export const rowElementIn = (grid: HTMLElement, rowId: string): HTMLElement | null =>
  grid.querySelector<HTMLElement>(`[data-bmesh-row-id="${cssEscape(rowId)}"]`);

/** The label cell of a group row: it stands for every column that has no cell of its own. */
const GROUP_CELL = "data-bmesh-group-cell";
/** A group's chevron acts for its cell: focus on it is not widget mode. */
export const GROUP_TOGGLE = "[data-bmesh-group-toggle]";

/** The cell of a column in THIS row (not of a grid nested in it), else the row's label cell. */
export const cellIn = (row: HTMLElement, columnId: string): HTMLElement | null => {
  for (const cell of row.querySelectorAll<HTMLElement>(
    `[data-bmesh-column-id="${cssEscape(columnId)}"]`,
  )) {
    if (cell.closest("[data-bmesh-row-id]") === row) return cell;
  }
  return groupCellOf(row);
};

const scrollIn = (element: HTMLElement): void => {
  // Test DOMs may lack the method.
  element.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  showHeader(element);
};

type AnyTarget = { kind: string; rowId?: string; columnId?: string; rowKey?: string } | undefined;
export const targetsEqual = (a: AnyTarget, b: AnyTarget): boolean =>
  a?.kind === b?.kind &&
  a?.rowId === b?.rowId &&
  a?.columnId === b?.columnId &&
  a?.rowKey === b?.rowKey;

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
  /** Among the rows that were drawn then, from `lastStart` on. */
  let lastRowIndex = 0;
  let lastStart: number | undefined;
  let lastColumnId: string | undefined;
  /** The cell of a running move: `current` and `stop` already say so when its focusin comes. */
  let moving: HTMLElement | undefined;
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
          targetsEqual(current, target) &&
          grid.contains(stop) &&
          targetsEqual(targetOfElement(stop!)?.target, target)
        )
          return stop;
        const row = rowElementIn(grid, target.rowId);
        return row === null ? null : cellIn(row, target.columnId);
      }
    }
  };

  const forceNested = (root: HTMLElement): void => {
    for (const element of root.querySelectorAll<HTMLElement>(NESTED_FOCUSABLE)) {
      if (element === stop || element.closest(DRAFTS) || isInDetail(element)) continue;
      // Roving cells themselves carry -1 already; nested controls are forced to -1.
      if (element.tabIndex !== -1) element.tabIndex = -1;
    }
  };

  // True after a full sweep while the stop stayed put. Rows that mount are swept one by one by the
  // observer, so a scroll frame asks the whole grid nothing (PF-SCROLL, PF-HSCROLL).
  let swept = false;

  const setStop = (element: HTMLElement): void => {
    if (stop !== element) swept = false;
    if (stop !== null && stop !== element && stop.isConnected) stop.tabIndex = -1;
    stop = element;
    if (element.tabIndex !== 0) element.tabIndex = 0;
  };

  /** Of a column: the header of a group is no first stop. */
  const firstHeader = (): HTMLElement | null =>
    gridElement?.querySelector<HTMLElement>(".bmesh-header-cell") ?? null;

  const remember = (target: FocusTarget): void => {
    current = target;
    if (target.kind === "cell") {
      lastColumnId = target.columnId;
      const index = deps.rowIds().indexOf(target.rowId);
      if (index >= 0) {
        lastRowIndex = index;
        lastStart = deps.windowStart?.();
      }
    } else if (target.kind === "header") {
      lastColumnId = target.columnId;
    }
  };

  /** In a detail row of this grid, and so not the grid's. */
  const isInDetail = (element: Element): boolean => {
    const content = element.closest(DETAIL);
    return !!content && !content.contains(gridElement);
  };

  const hasFocus = (): boolean => {
    const active = gridElement && activeElementOf(gridElement);
    return (
      active !== null &&
      !active.closest(DRAFTS) &&
      !isInDetail(active) &&
      gridElement?.contains(active) === true
    );
  };

  const moveTo: FocusController["moveTo"] = (target, options = {}) => {
    const element = elementOf(target);
    if (element === null) {
      // Not drawn: a key waits for it (use-grid-interactions). Without a Grid element there is only
      // the grid state to move.
      if (gridElement === null && target.kind === "cell") {
        deps.onCellFocus?.(target.rowId, target.columnId, false);
        remember(target);
      }
      return false;
    }
    remember(target);
    // The browser computes style and layout inside both calls. They come before the row composer
    // writes the new state (`held`), so there is next to nothing to compute: the frame does it once.
    if (options.focus !== false) {
      if (options.scroll !== false) scrollIn(element);
      setStop(element);
      // An app listener may move the focus on from inside the call: the outer move runs all tasks, in
      // the order of the events.
      const isOuter = held === undefined;
      const tasks = (held ??= []);
      moving = element;
      element.focus({ preventScroll: true });
      if (isOuter) {
        held = undefined;
        for (const task of tasks) task();
        moving = undefined;
      }
    } else setStop(element);
    if (target.kind === "cell" && targetsEqual(current, target)) {
      // A move that leaves the DOM focus where it is does not ask the grid for it either.
      const hasFocus = options.focus === false || activeElementOf(element) === element;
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
    const rowId = rowIds[Math.min(lastRowIndex, rowIds.length - 1)];
    if (rowId !== undefined && columnId !== undefined) {
      // Other rows are drawn now, as after a new query, which starts at its top: the index says nothing
      // of them, and the focus stays where the user can see it.
      const isMoved = deps.windowStart?.() !== lastStart;
      return { kind: "cell", rowId: (isMoved && deps.firstInView?.()) || rowId, columnId };
    }
    const header = firstHeader();
    const headerId = header?.getAttribute("data-bmesh-column-id");
    return headerId ? { kind: "header", columnId: headerId } : undefined;
  };

  const ensureTabStop = (): void => {
    const grid = gridElement;
    if (grid === null) return;
    let element = current === undefined ? null : elementOf(current);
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
    if (swept && element === stop && element.tabIndex === 0) return;
    if (stop === grid && grid !== element) grid.removeAttribute("tabindex");
    setStop(element);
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
      if (element === moving && element === stop) return current;
      // A grid in a detail row has cells of its own: they are not this one's.
      if (isInDetail(element)) return undefined;
      const resolved = targetOfElement(element);
      if (resolved === undefined) return undefined;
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
        setStop(element);
        // The element is new (same row id), or the focus was parked: DOM focus follows the active
        // target. The user's scroll position stays.
        if (!element.contains(activeElementOf(gridElement))) {
          element.focus({ preventScroll: true });
        }
        return;
      }
      const fallback = fallbackTarget();
      if (fallback === undefined) {
        ensureTabStop();
        return;
      }
      if (!moveTo(fallback, { scroll: false }) && fallback.kind === "cell") {
        deps.goTo?.(fallback.rowId, fallback.columnId); // not drawn yet
      }
    },
    enterWidget() {
      if (stop === null) return false;
      const control = Array.from(stop.querySelectorAll<HTMLElement>(NESTED)).find(
        (element) =>
          element !== stop && !element.hasAttribute("disabled") && !element.matches(GROUP_TOGGLE),
      );
      if (control === undefined) return false;
      control.focus();
      return true;
    },
    exitWidget() {
      stop?.focus({ preventScroll: true });
    },
    sweepNested(roots) {
      if (gridElement === null) return;
      if (roots === undefined) {
        forceNested(gridElement);
        return;
      }
      for (const root of roots) {
        if (
          !(root instanceof HTMLElement) ||
          !gridElement.contains(root) ||
          root.closest(DRAFTS) ||
          isInDetail(root)
        )
          continue;
        if (root !== stop && root.matches(NESTED_FOCUSABLE) && root.tabIndex !== -1) {
          root.tabIndex = -1;
        }
        // Most added nodes are text cells: nothing nested to look for.
        if (root.firstElementChild === null) continue;
        forceNested(root);
        // The open menu of the row actions, into the top layer, where no box clips it. It is new, or its row
        // changed its place: that takes it out of there, and no event says so.
        (
          root.closest<HTMLElement>(ROW_MENU) ?? root.querySelector<HTMLElement>(ROW_MENU)
        )?.showPopover?.();
      }
    },
    afterFocus(task) {
      if (held === undefined) task();
      else held.push(task);
    },
  };
};
