/**
 * The grid's command executor (master plan §8.17, §8.20, D-22). One set of delegated listeners on
 * the Grid element (`delegated-events.ts`) feeds the pure key map (`keyboard-map.ts`) and the
 * click policy; the roving focus controller (`focus-controller.ts`) moves focus imperatively.
 */
import {
  editSeamsOf,
  interactionOf,
  resolveInteractionOptions,
  type CellRef,
  type GridApi,
  type GridSnapshot,
  type RangeSelection,
  type ResolvedInteractionOptions,
  type Selection,
} from "@bmesh/core";
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent, PointerEvent } from "react";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { offsetOutside } from "../components/body/retained-rows";
import { gridOptionsOf } from "../hooks/grid-options";
import { buildTsvForRange } from "./copy-tsv";
import { cssEscape } from "./css-escape";
import { attachDelegatedEvents } from "./delegated-events";
import {
  createFocusController,
  GROUP_TOGGLE,
  targetOfElement,
  targetsEqual,
  type FocusControllerRuntime,
} from "./focus-controller";
import {
  chordOf,
  resolveKey,
  type FocusRowKind,
  type FocusTarget,
  type GridCommand,
} from "./keyboard-map";
import {
  formatBlockedCopyAnnouncement,
  formatCopiedCellsAnnouncement,
  formatLiveAnnouncement,
} from "./live-announcements";
import {
  clearRangeSelection,
  clearSelectionWithEscape,
  dragRangeSelection,
  extendRangeSelection,
  extendRowSelection,
  replaceRowSelection,
  startRangeSelection,
  toggleRowSelection,
} from "./selection-reducer";
import { getVisibleColumnIds } from "./visible-cell-navigation";

export interface UseGridInteractionsOptions {
  hasDetailRows?: boolean;
  onAnnounce?: (message: string) => void;
}

interface KeyEventLike {
  readonly key: string;
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly target: EventTarget | null;
  readonly defaultPrevented?: boolean;
  readonly isComposing?: boolean;
  preventDefault(): void;
}

interface ClickEventLike {
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly detail: number;
  readonly target: EventTarget | null;
}

export interface GridInteractions extends GridInteractionHandlers {
  /** Ref callback for the Grid element: attaches the delegated listeners and the roving focus. */
  attachGrid(element: HTMLElement | null): void;
  readonly focus: FocusControllerRuntime;
}

/** Entry points outside the Grid-element delegation (portal-rendered custom cells, tests). */
export interface GridInteractionHandlers {
  onViewportKeyDown(event: ReactKeyboardEvent<HTMLElement>): void;
  onRowClick(rowId: string, event: MouseEvent<HTMLElement>): void;
  onCellPointerDown(cell: CellRef, event: PointerEvent<HTMLElement>): void;
  onCellPointerMove(cell: CellRef, event: PointerEvent<HTMLElement>): void;
  onCellPointerUp(cell: CellRef, event: PointerEvent<HTMLElement>): void;
  onCellPointerCancel(): void;
}

interface PendingPointerRange {
  anchor: CellRef;
  startX: number;
  startY: number;
  dragging: boolean;
}

/** An off-window keyboard move scrolls to its target again after this long without a change… */
const MOVE_REASSERT_QUIET_MS = 100;
/** …and is dropped this long after the key press if the target is still scrolled out of view. */
const MOVE_REASSERT_LIMIT_MS = 1_000;

/** Inner controls of a cell (also counted when forced to `tabIndex=-1`). */
const INNER_CONTROL = "a[href],button,input,select,textarea,[data-bmesh-interactive]";
/** The controls that widget mode reaches: a chevron acts for its cell instead. */
const WIDGET_CONTROL = `:is(${INNER_CONTROL}):not(${GROUP_TOGGLE})`;
const EDITOR = "[data-bmesh-editor]";
const MENU = '[role="menu"],[role="dialog"],[role="listbox"]';

const getNavigableRowIds = <TRow>(snapshot: GridSnapshot<TRow>): readonly string[] => {
  if (snapshot.rows.length === 0) return snapshot.rowIdByIndex;
  return snapshot.rows
    .filter((row) => row.kind !== "detail" && row.kind !== "placeholder")
    .map((row) => row.rowId);
};

/**
 * The body's index space: absolute display indices, so Ctrl+End, PageDown and a focused row outside
 * the window reach every row (§8.20: an off-window target scrolls in and fetches one window).
 */
interface BodyModel<TRow> {
  readonly rows: ReturnType<GridApi<TRow>["_displayRows"]>;
  readonly count: number;
  /** -1 when the row is not on display. */
  indexOf(rowId: string): number;
  /** Undefined for a target that is not mounted yet: outside the window, or still loading. */
  idAt(index: number): string | undefined;
  /** Rows the keyboard passes over: detail rows, and slots whose block failed. */
  skips(index: number): boolean;
}

const bodyModelOf = <TRow>(api: GridApi<TRow>, snapshot: GridSnapshot<TRow>): BodyModel<TRow> => {
  const rows = api._displayRows();
  return {
    rows,
    count: rows.size(),
    indexOf: (rowId) => rows.indexOf(rowId) ?? -1,
    idAt(index) {
      const row = rows.rowAt(index);
      return row !== undefined &&
        row.kind !== "placeholder" &&
        snapshot.rowIdByIndex.includes(row.rowId)
        ? row.rowId
        : undefined;
    },
    skips(index) {
      const row = rows.rowAt(index);
      return row?.kind === "detail" || (row?.kind === "placeholder" && row.state === "error");
    },
  };
};

/** The row a move to `index` lands on; -1 is the header. Turns back at the end of the body. */
const landingOf = <TRow>(model: BodyModel<TRow>, index: number, from: number): number => {
  const step = index < from ? -1 : 1;
  let at = index;
  while (model.skips(at)) at += step;
  if (at < model.count) return at;
  at = index;
  while (model.skips(at)) at -= 1;
  return at;
};

const selectableDataRowIds = <TRow>(api: GridApi<TRow>): string[] => {
  const snapshot = api.getSnapshot();
  if (snapshot.rows.length === 0) return [...snapshot.rowIdByIndex];
  return snapshot.rows.flatMap((row) => (row.kind === "data" ? [row.rowId] : []));
};

type DetailInteractionApi<TRow> = GridApi<TRow> & { toggleDetail?: (rowId: string) => unknown };

const isDetailExpanded = <TRow>(api: GridApi<TRow>, rowId: string): boolean =>
  api.getSnapshot().rows.some((row) => row.kind === "detail" && row.parentRowId === rowId) ||
  api.getState().expandedDetail.includes(rowId);

const selectedRangeForCopy = <TRow>(api: GridApi<TRow>): RangeSelection | undefined => {
  const snapshot = api.getSnapshot();
  if (snapshot.selection.kind === "explicit" && snapshot.selection.ranges?.[0]) {
    return snapshot.selection.ranges[0];
  }
  const focused = snapshot.focusedCell;
  if (!focused) return undefined;
  return { anchor: focused, focus: focused };
};

const hasMultiCellRange = <TRow>(selection: Selection<TRow>): boolean =>
  selection.kind === "explicit" &&
  (selection.ranges ?? []).some(
    (range) =>
      range.anchor.rowId !== range.focus.rowId || range.anchor.columnId !== range.focus.columnId,
  );

const asElement = (target: EventTarget | null): Element | null =>
  target !== null && typeof (target as Element).closest === "function" ? (target as Element) : null;

export const interactionPolicyOf = <TRow>(api: GridApi<TRow>): ResolvedInteractionOptions<TRow> =>
  resolveInteractionOptions(gridOptionsOf(api).get("interaction"));

export const useGridInteractions = <TRow>(
  api: GridApi<TRow>,
  options: UseGridInteractionsOptions = {},
): GridInteractions => {
  // Latest options without changing the handlers' identity: rows and cells are memoised on it.
  const optionsRef = useRef(options);
  // On commit, not in render: a render that React discards must not reach the handlers.
  useLayoutEffect(() => {
    optionsRef.current = options;
  });
  // INV-13: async work (the clipboard promise) must not touch the app after unmount.
  const disposedRef = useRef(false);
  const handlers = useMemo(() => createGridInteractions(api, optionsRef, disposedRef), [api]);
  useEffect(() => {
    disposedRef.current = false;
    return () => {
      disposedRef.current = true;
    };
  }, []);
  return handlers;
};

export const createGridInteractions = <TRow>(
  api: GridApi<TRow>,
  optionsRef: { readonly current: UseGridInteractionsOptions },
  disposedRef: { readonly current: boolean } = { current: false },
): GridInteractions => {
  let pending: PendingPointerRange | undefined;
  let detach: (() => void) | undefined;

  /** `hasFocus`: the DOM focus is on the cell, so the grid need not ask for it. */
  const recordFocus = (rowId: string, columnId: string, hasFocus: boolean): void => {
    const focused = api.getSnapshot().focusedCell;
    if (focused?.rowId === rowId && focused.columnId === columnId) return;
    if (hasFocus) api.focusCell(rowId, columnId, true);
    else api.focusCell(rowId, columnId);
  };

  const focus = createFocusController({
    rowIds: () => getNavigableRowIds(api.getSnapshot()),
    columnIds: () => getVisibleColumnIds(api.getSnapshot()),
    onCellFocus: recordFocus,
    collapsedInto(rowId) {
      let id = api._parentGroupId(rowId);
      while (id !== undefined) {
        const group = api.getRenderRow(id);
        // An open group on display does not hide the row: it was deleted or moved.
        if (group?.kind === "group") return group.expanded ? undefined : id;
        if (group?.kind === "data") return group.tree?.expanded ? undefined : id;
        id = api._parentGroupId(id);
      }
      return undefined;
    },
    loading: () =>
      api.getSnapshot().rows.some((row) => row.kind === "placeholder" && row.state === "loading"),
    scrollToRow: (rowId) => {
      api.scrollToRow(rowId);
    },
  });

  const announce = (message: string): void => optionsRef.current.onAnnounce?.(message);
  const policy = (): ResolvedInteractionOptions<TRow> => interactionPolicyOf(api);

  const copySelection = (): void => {
    const range = selectedRangeForCopy(api);
    const snapshot = api.getSnapshot();
    const format = { messages: snapshot.messages, locale: snapshot.locale };
    if (!range) {
      announce(formatLiveAnnouncement({ kind: "copyEmpty" }, format));
      return;
    }
    const result = buildTsvForRange({ api, snapshot, range });
    if (!result.ok) {
      announce(formatBlockedCopyAnnouncement(format));
      return;
    }
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(result.tsv).then(
        () => {
          if (disposedRef.current) return;
          announce(
            formatCopiedCellsAnnouncement(result.cellCount, {
              ...format,
              ...(result.skippedRowCount !== undefined
                ? { skippedRowCount: result.skippedRowCount }
                : {}),
            }),
          );
        },
        () => {
          // Clipboard permission denied or document not focused: nothing was copied.
        },
      );
    }
  };

  const selectAllMatching = (): void => {
    const snapshot = api.getSnapshot();
    const rowIds = selectableDataRowIds(api);
    const sel = snapshot.selection;
    const allLoadedSelected =
      sel.kind === "explicit" && rowIds.length > 0 && rowIds.every((id) => sel.rowIds.has(id));
    if (allLoadedSelected || sel.kind === "all-matching") {
      if (api.getCapabilities().selectAllAcrossPages) api.selectAllMatching();
      return;
    }
    const current = sel.kind === "explicit" ? sel : undefined;
    api.setSelection({
      kind: "explicit",
      rowIds: new Set(rowIds),
      ...(current?.ranges ? { ranges: current.ranges } : {}),
      ...(rowIds[0] ? { rowAnchorId: rowIds[0] } : {}),
    });
  };

  // ── Focus context ──

  const controlKeys = (): string[] => {
    const grid = focus.grid();
    if (grid === null) return [];
    // State rows are children of the Grid element: no query over every cell on each key.
    return Array.from(grid.children).flatMap((row) => {
      const key = row.getAttribute("data-bmesh-state");
      return key && key !== "loading" && row.querySelector("[data-bmesh-state-cell]") ? [key] : [];
    });
  };

  /** The target a key acts on: the focused element, else the grid's focused cell. */
  const currentTarget = (eventTarget: EventTarget | null): FocusTarget | undefined => {
    const element = asElement(eventTarget);
    if (element !== null) {
      const adopted = targetOfElement(element);
      if (adopted !== undefined) {
        return focus.adopt(element) ?? adopted.target;
      }
    }
    const active = focus.active();
    if (active !== undefined && (element === null || focus.grid() === null)) return active;
    const snapshot = api.getSnapshot();
    const focused = snapshot.focusedCell;
    if (focused) return { kind: "cell", ...focused };
    const rowId = getNavigableRowIds(snapshot)[0];
    const columnId = getVisibleColumnIds(snapshot)[0];
    if (rowId !== undefined && columnId !== undefined) return { kind: "cell", rowId, columnId };
    return active;
  };

  const rowKindOf = (target: FocusTarget): FocusRowKind => {
    if (target.kind === "header") return "header";
    if (target.kind === "control-row") return "control";
    const row = api.getRenderRow(target.rowId);
    if (row?.kind === "group") return "group";
    // A child-rows status row is a one-cell control row: Enter runs "Try again".
    if (row?.kind === "child") return row.status === undefined ? "child" : "control";
    return "data";
  };

  // ── Off-window moves (§8.20: the target scrolls in; one window is fetched) ──
  interface PendingMove {
    readonly index: number;
    /** The loading slot in a group: it keeps its place when groups above change size. */
    readonly slot: string | undefined;
    readonly columnId: string;
    /** `Date.now()` after which the move is dropped instead of re-asserted. */
    readonly expiresAt: number;
  }
  let pendingMove: PendingMove | undefined;
  let reassertTimer: ReturnType<typeof setTimeout> | undefined;

  const cancelReassert = (): void => {
    if (reassertTimer !== undefined) clearTimeout(reassertTimer);
    reassertTimer = undefined;
  };
  const dropMove = (): void => {
    if (pendingMove === undefined) return;
    pendingMove = undefined;
    cancelReassert();
    focus.setAwaiting(false);
  };
  /** Where the pending move goes now; undefined once its slot is gone (its group collapsed). */
  const pendingIndex = (move: PendingMove): number | undefined =>
    move.slot === undefined ? move.index : api._displayRows().indexOf(move.slot);

  /**
   * Wheel movement queued before the key press can land after the move's scroll and drag the target
   * out again; the move would then wait forever. Once scrolling is quiet, scroll to the target
   * again. The deadline keeps this from pulling back a user who carries on scrolling.
   */
  const armReassert = (): void => {
    cancelReassert();
    reassertTimer = setTimeout(() => {
      reassertTimer = undefined;
      const move = pendingMove;
      const index = move && pendingIndex(move);
      // In view but not there yet: its block is still loading, however long that takes.
      if (move === undefined || (index !== undefined && isIndexInView(index))) return;
      if (index === undefined || Date.now() >= move.expiresAt) {
        dropMove();
        return;
      }
      scrollToIndex(index, api.getSnapshot());
      armReassert();
    }, MOVE_REASSERT_QUIET_MS);
  };

  const topOf = <T>(index: number, snapshot: GridSnapshot<T>): number => {
    const { rows, renderRowMetrics: metrics, viewport } = snapshot;
    const first = snapshot.rowsStartIndex ?? 0;
    const start = snapshot.rowsStartOffset ?? 0;
    const inside = metrics?.offsets[index - first];
    if (inside !== undefined) return start + inside;
    const height = metrics?.totalHeight ?? rows.length * viewport.rowHeight;
    return offsetOutside(index, { first, count: rows.length, start, height }, viewport.rowHeight);
  };

  const isIndexInView = (index: number): boolean => {
    const scroller = focus.grid()?.querySelector<HTMLElement>(".bmesh-viewport");
    if (!scroller) return false;
    const snapshot = api.getSnapshot();
    const { rowHeight, containerHeight } = snapshot.viewport;
    const top = topOf(index, snapshot) - scroller.scrollTop;
    return top > -rowHeight && top < (scroller.clientHeight || containerHeight);
  };

  const scrollToIndex = <T>(index: number, snapshot: GridSnapshot<T>): boolean => {
    const scroller = focus.grid()?.querySelector<HTMLElement>(".bmesh-viewport");
    if (!scroller) return false;
    const rowHeight = snapshot.viewport.rowHeight;
    const start = snapshot.rowsStartIndex ?? 0;
    const height = scroller.clientHeight || snapshot.viewport.containerHeight;
    const top = topOf(index, snapshot);
    scroller.scrollTop = Math.max(0, index >= start ? top + rowHeight - height : top);
    return true;
  };

  const moveOffWindow = <T>(index: number, columnId: string, snapshot: GridSnapshot<T>): void => {
    if (focus.grid()?.querySelector(".bmesh-viewport") == null) return;
    const rows = api._displayRows();
    const id = rows.rowAt(index)?.rowId;
    pendingMove = {
      index,
      slot: id !== undefined && rows.indexOf(id) !== undefined ? id : undefined,
      columnId,
      expiresAt: Date.now() + MOVE_REASSERT_LIMIT_MS,
    };
    focus.setAwaiting(true);
    if (!isIndexInView(index)) scrollToIndex(index, snapshot);
    armReassert();
  };

  const settlePendingMove = (): void => {
    if (pendingMove === undefined) return;
    const index = pendingIndex(pendingMove);
    const model = bodyModelOf(api, api.getSnapshot());
    if (index === undefined || model.skips(index)) {
      dropMove(); // its group collapsed, or its block failed: focus stays where it is
      return;
    }
    const rowId = model.idAt(index);
    if (rowId === undefined) {
      if (!isIndexInView(index)) armReassert(); // re-armed until scrolling is quiet
      return;
    }
    const { columnId } = pendingMove;
    pendingMove = undefined;
    cancelReassert();
    const keyboardInGrid = focus.hasFocus();
    if (!focus.moveTo({ kind: "cell", rowId, columnId }, { focus: keyboardInGrid })) {
      focus.setAwaiting(true);
    }
    api._notifyRowFocus(rowId, "keyboard");
  };

  /** Runs on what the key press was resolved against (`element`: the target's, if mounted). */
  const runCommand = (
    command: GridCommand,
    target: FocusTarget,
    event: KeyEventLike,
    snapshot: GridSnapshot<TRow>,
    model: BodyModel<TRow>,
    columnIds: readonly string[],
    controls: readonly string[],
    element: HTMLElement | null,
  ): void => {
    switch (command.type) {
      case "move": {
        let next: FocusTarget | undefined;
        const from = target.kind === "cell" ? model.indexOf(target.rowId) : -1;
        const index =
          command.row < controls.length
            ? -1
            : landingOf(model, command.row - controls.length, from);
        if (command.row < 0 || (index < 0 && controls.length === 0)) {
          const columnId = columnIds[command.column];
          if (columnId !== undefined) next = { kind: "header", columnId };
        } else if (command.row < controls.length) {
          const rowKey = controls[command.row];
          if (rowKey !== undefined) next = { kind: "control-row", rowKey };
        } else {
          const rowId = model.idAt(index);
          const columnId = columnIds[command.column];
          if (rowId === undefined && columnId !== undefined) {
            moveOffWindow(index, columnId, snapshot);
            return;
          }
          if (rowId !== undefined && columnId !== undefined)
            next = { kind: "cell", rowId, columnId };
        }
        if (next === undefined) return;
        if (command.extend && next.kind === "cell" && target.kind === "cell") {
          api.setSelection(
            extendRangeSelection(
              snapshot.selection,
              { rowId: next.rowId, columnId: next.columnId },
              { rowId: target.rowId, columnId: target.columnId },
            ),
          );
        }
        if (!focus.moveTo(next) && next.kind === "cell") return;
        if (next.kind === "cell") api._notifyRowFocus(next.rowId, "keyboard");
        return;
      }
      case "sort":
        element?.dispatchEvent(
          new MouseEvent("click", { bubbles: true, cancelable: true, shiftKey: command.multi }),
        );
        return;
      case "select-all": {
        const checkbox = element?.querySelector<HTMLElement>('input[type="checkbox"]');
        if (checkbox) checkbox.click();
        else selectAllMatching();
        return;
      }
      case "select-all-matching":
        selectAllMatching();
        return;
      case "toggle-row-selection":
        if (target.kind === "cell" && isDataRow(target.rowId)) {
          api.setSelection(toggleRowSelection(snapshot.selection, target.rowId));
        }
        return;
      case "toggle-group-selection":
        element
          ?.closest("[data-bmesh-row-id]")
          ?.querySelector<HTMLElement>('input[type="checkbox"]')
          ?.click();
        return;
      case "range-from-anchor":
        if (target.kind === "cell" && isDataRow(target.rowId)) {
          api.setSelection(
            extendRowSelection(snapshot.selection, target.rowId, (anchorId, focusId) =>
              api.getRowRangeIds(anchorId, focusId),
            ),
          );
        }
        return;
      case "expand-group":
      case "collapse-group":
      case "toggle-group":
        if (target.kind === "cell") api.toggleGroup(target.rowId);
        return;
      case "focus-parent-group": {
        const parentId = target.kind === "cell" ? api._parentGroupId(target.rowId) : undefined;
        if (parentId === undefined || target.kind !== "cell") return;
        focus.moveTo({ ...target, rowId: parentId });
        api._notifyRowFocus(parentId, "keyboard");
        return;
      }
      case "toggle-children":
        if (target.kind === "cell") api.toggleChildren(target.rowId);
        return;
      case "toggle-detail":
        if (target.kind === "cell") {
          (api as DetailInteractionApi<TRow>).toggleDetail?.(target.rowId);
        }
        return;
      case "edit":
        if (target.kind === "cell") {
          editSeamsOf(api).activate(target.rowId, target.columnId, command.trigger);
        }
        return;
      case "enter-widget":
        focus.enterWidget();
        return;
      case "exit-widget":
        focus.exitWidget();
        return;
      case "open-row":
        if (target.kind === "cell") interactionOf(api).setOpenRow(target.rowId, "enter");
        return;
      case "run-control":
        element?.querySelector<HTMLElement>(INNER_CONTROL)?.click();
        return;
      case "copy":
        copySelection();
        return;
      case "escape": {
        const selection = snapshot.selection;
        if (command.clear === "range-then-selection") {
          api.setSelection(clearSelectionWithEscape(selection));
        } else if (selection.kind === "explicit" && (selection.ranges?.length ?? 0) > 0) {
          api.setSelection(clearRangeSelection(selection));
        }
        return;
      }
      case "open-column-menu": {
        const trigger =
          element?.querySelector<HTMLElement>("[data-bmesh-header-control] [aria-haspopup]") ??
          element?.querySelector<HTMLElement>("[data-bmesh-header-control] button");
        if (trigger) {
          trigger.click();
        }
        return;
      }
      case "context-menu": {
        // Without an attached Grid element, resolve the cell from the event's scope.
        const scope = asElement(event.target);
        const fallback =
          element === null && target.kind === "cell" && scope !== null
            ? (scope.querySelector<HTMLElement>(
                `[data-bmesh-row-id="${cssEscape(target.rowId)}"] [data-bmesh-column-id="${cssEscape(target.columnId)}"]`,
              ) ??
              scope.querySelector<HTMLElement>(`[data-bmesh-row-id="${cssEscape(target.rowId)}"]`))
            : null;
        const rect = (element ?? fallback ?? focus.grid() ?? scope)?.getBoundingClientRect();
        const anchor = rect
          ? { x: rect.left, y: rect.bottom, width: rect.width, height: rect.height }
          : { x: 0, y: 0, width: 0, height: 0 };
        if (target.kind === "header") {
          element?.dispatchEvent(
            new MouseEvent("contextmenu", {
              bubbles: true,
              cancelable: true,
              clientX: anchor.x,
              clientY: anchor.y,
            }),
          );
          return;
        }
        if (target.kind === "cell") {
          const { rowId, columnId } = target;
          api._notifyContextMenu(
            rowKindOf(target) === "group"
              ? { target: "group", rowId, anchor }
              : { target: "cell", rowId, columnId, anchor },
          );
        }
        return;
      }
      case "none":
      case "noop":
        return;
    }
    void event;
  };

  /** In a match of `selector` that is in the grid or in a portal: not one that holds the grid. */
  const isInside = (element: Element | null, selector: string): boolean => {
    const found = element?.closest(selector);
    return found != null && !found.contains(focus.grid());
  };

  const handleKeyDown = (event: KeyEventLike): void => {
    if (event.defaultPrevented) return;
    const element = asElement(event.target);
    if (isInside(element, `${EDITOR},${MENU}`)) return;
    // A control outside any roving cell (app chrome, a portal) owns its keys.
    if (element && isInside(element, INNER_CONTROL) && !targetOfElement(element)) return;
    // While a move waits for its row, DOM focus is still on the old one: this key goes on from where
    // that move goes, or a held arrow key would lose steps.
    const waitsForRow = pendingMove === undefined && focus.isAwaiting() && focus.active();
    const target = waitsForRow || currentTarget(event.target);
    if (target === undefined) return;
    const waitingIndex = pendingMove && pendingIndex(pendingMove);
    const snapshot = api.getSnapshot();
    const model = bodyModelOf(api, snapshot);
    const columnIds = getVisibleColumnIds(snapshot);
    const controls = controlKeys();
    const rowKind = rowKindOf(target);
    const cellElement = focus.elementOf(target);
    const columnId = target.kind === "control-row" ? undefined : target.columnId;
    const rowIndex =
      target.kind === "header"
        ? -1
        : target.kind === "control-row"
          ? Math.max(0, controls.indexOf(target.rowKey))
          : controls.length + (waitingIndex ?? model.indexOf(target.rowId));
    if (target.kind === "cell" && model.indexOf(target.rowId) < 0) return;
    const grid = focus.grid();
    const renderRow = target.kind === "cell" ? api.getRenderRow(target.rowId) : undefined;
    const editState =
      target.kind === "cell"
        ? editSeamsOf(api).getCellEditState(target.rowId, target.columnId)
        : undefined;
    // Widget mode: focus is on a nested control of the active cell.
    const widgetMode =
      cellElement !== null &&
      element !== null &&
      element !== cellElement &&
      cellElement.contains(element) &&
      element.closest(GROUP_TOGGLE) === null;
    const column =
      columnId === undefined || typeof api.getNormalizedColumns !== "function"
        ? undefined
        : api.getNormalizedColumns().find((candidate) => candidate.id === columnId);
    const command = resolveKey(
      {
        rowKind,
        rowIndex,
        columnIndex: columnId === undefined ? 0 : Math.max(0, columnIds.indexOf(columnId)),
        rowCount: controls.length + model.count,
        columnCount: columnIds.length,
        viewportHeight: snapshot.viewport.containerHeight,
        rowHeight: snapshot.viewport.rowHeight,
        rtl: grid?.closest("[dir]")?.getAttribute("dir") === "rtl",
        editorOpen: editState?.phase === "editing",
        menuOpen: false,
        widgetMode,
        selectionColumn:
          cellElement?.getAttribute("data-bmesh-column-type") === "selection" ||
          (rowKind === "header" && cellElement?.querySelector('input[type="checkbox"]') != null),
        sortable:
          rowKind === "header" &&
          column !== undefined &&
          (column.kind !== "schema" ||
            (column.column as { sortable?: boolean }).sortable !== false),
        editable:
          target.kind === "cell" && rowKind === "data" && editSeamsOf(api).hasController()
            ? editSeamsOf(api).canEdit(target.rowId, target.columnId)
            : false,
        innerControls: cellElement?.querySelectorAll(WIDGET_CONTROL).length ?? 0,
        treeToggle: cellElement?.querySelector("[data-bmesh-tree-toggle]") != null,
        expanded:
          renderRow?.kind === "data" && renderRow.tree !== undefined
            ? renderRow.tree.expanded
            : renderRow?.kind === "group"
              ? renderRow.expanded
              : target.kind === "cell"
                ? isDetailExpanded(api, target.rowId)
                : false,
        hasDetail: optionsRef.current.hasDetailRows === true,
        hasParentGroup:
          (rowKind === "child" && cellElement?.closest(".bmesh-tree-cell") != null) ||
          (rowKind === "group" &&
            target.kind === "cell" &&
            api._parentGroupId(target.rowId) !== undefined),
        escape: policy().escape,
        composing: event.isComposing === true,
      },
      chordOf(event),
    );
    if (command.type === "none") {
      // Tab leaves the grid: make sure no nested control is a stop before the browser moves on.
      if (event.key === "Tab") {
        focus.sweepNested();
        focus.ensureTabStop();
      }
      return;
    }
    event.preventDefault();
    runCommand(command, target, event, snapshot, model, columnIds, controls, cellElement);
  };

  // ── Pointer and click ──

  const cellRefOf = (eventTarget: EventTarget | null): CellRef | undefined => {
    const element = asElement(eventTarget);
    const resolved = element === null ? undefined : targetOfElement(element);
    return resolved?.target.kind === "cell"
      ? { rowId: resolved.target.rowId, columnId: resolved.target.columnId }
      : undefined;
  };

  const isInteractive = (eventTarget: EventTarget | null): boolean => {
    return isInside(asElement(eventTarget), policy().interactiveSelector);
  };

  const isDataRow = (rowId: string): boolean => {
    const kind = api.getRenderRow(rowId)?.kind as string | undefined;
    return kind === undefined || kind === "data";
  };
  /** A child row: it opens like a data row, but is never selected or edited. */
  const isLine = (rowId: string): boolean => {
    const row = api.getRenderRow(rowId);
    return row?.kind === "child" && row.status === undefined;
  };

  const rowClick = (rowId: string, event: ClickEventLike): void => {
    const snapshot = api.getSnapshot();
    const mode = isLine(rowId) && policy().rowClick !== "open" ? "none" : policy().rowClick;
    if (mode === "open") {
      // §8.17.1 exclusions: Shift, double-click, interactive target, a multi-cell range.
      if (!event.shiftKey && event.detail <= 1 && !hasMultiCellRange(snapshot.selection)) {
        interactionOf(api).setOpenRow(rowId, "click");
      }
    } else if (mode === "replace") {
      if (event.shiftKey) {
        api.setSelection(
          extendRowSelection(snapshot.selection, rowId, (anchorId, focusId) =>
            api.getRowRangeIds(anchorId, focusId),
          ),
        );
      } else if (event.ctrlKey || event.metaKey) {
        api.setSelection(toggleRowSelection(snapshot.selection, rowId));
      } else {
        api.setSelection(replaceRowSelection(snapshot.selection, rowId));
      }
    } else if (mode === "toggle") {
      api.setSelection(toggleRowSelection(snapshot.selection, rowId));
    }
    api._notifyRowClick(rowId, {
      shift: event.shiftKey,
      ctrl: event.ctrlKey,
      meta: event.metaKey,
      alt: event.altKey,
    });
  };

  const pointerDown = (
    cell: CellRef,
    event: { pointerType: string; target: EventTarget | null; clientX: number; clientY: number },
  ): void => {
    if (event.pointerType === "touch" || isInteractive(event.target)) return;
    if (api.getRenderRow(cell.rowId)?.kind === "group") return; // a group row starts no range
    pending = { anchor: cell, startX: event.clientX, startY: event.clientY, dragging: false };
  };
  const pointerMove = (cell: CellRef, event: { clientX: number; clientY: number }): void => {
    if (!pending) return;
    const dx = event.clientX - pending.startX;
    const dy = event.clientY - pending.startY;
    if (!pending.dragging && Math.hypot(dx, dy) <= 3) return;
    pending.dragging = true;
    api.setSelection(dragRangeSelection(api.getSnapshot().selection, pending.anchor, cell));
  };
  const pointerUp = (cell: CellRef): void => {
    if (!pending) return;
    const selection = pending.dragging
      ? dragRangeSelection(api.getSnapshot().selection, pending.anchor, cell)
      : startRangeSelection(api.getSnapshot().selection, pending.anchor);
    pending = undefined;
    api.setSelection(selection);
    focus.moveTo({ kind: "cell", ...cell }, { scroll: false });
  };

  // Restore after structure changes (INV-12), coalesced to one check per frame.
  let restoreFrame: number | undefined;
  let hadFocus = false;
  let sweptRows: unknown;
  let sweptStart: number | undefined;
  const scheduleRestore = (): void => {
    if (restoreFrame !== undefined || focus.grid() === null) return;
    const raf =
      typeof requestAnimationFrame === "function"
        ? requestAnimationFrame
        : (cb: () => void) => setTimeout(cb, 16) as unknown as number;
    restoreFrame = raf(() => {
      restoreFrame = undefined;
      if (focus.grid() === null) return;
      // The observer sweeps the rows that mount. A control that became focusable in a row that stays
      // is looked for in the whole grid, once the scroll rests: not in every frame (PF-SCROLL).
      const { rows, rowsStartIndex } = api.getSnapshot();
      if (rowsStartIndex !== sweptStart) {
        sweptStart = rowsStartIndex;
        scheduleRestore();
      } else if (rows !== sweptRows) {
        sweptRows = rows;
        focus.sweepNested();
      }
      settlePendingMove();
      // INV-12: a refresh or refetch empties the window for a moment. The rows that come back
      // decide where focus lands (same row id, else the clamped index); falling back to the header
      // now would answer a question that is not settled yet. An empty result (success, no rows)
      // is not busy and does fall back (E-133), unless the grid counts rows: the data shrank, and
      // the rows of the new window are on their way.
      const { queryState, totalCount = 0 } = api.getSnapshot();
      const busy =
        queryState.kind === "loading" ||
        queryState.kind === "refreshing" ||
        (queryState.kind === "success" && totalCount > 0);
      if (busy && rows.length === 0 && focus.active()?.kind === "cell") return;
      if (hadFocus || focus.hasFocus()) focus.restoreAfterStructureChange();
      else focus.ensureTabStop();
    });
  };

  /** An element of the grid got the DOM focus. */
  const focusArrived = (element: Element): void => {
    const before = focus.active();
    const target = focus.adopt(element);
    // Someone moved the focus while a far row was awaited: the keys go on from here.
    if (target !== undefined && !targetsEqual(before, target)) dropMove();
    if (target?.kind !== "cell") return;
    // From a control inside the cell the focus moves on to the cell itself.
    recordFocus(target.rowId, target.columnId, element.hasAttribute("data-bmesh-column-id"));
    api._notifyRowFocus(target.rowId, "mouse");
  };

  const attachGrid = (element: HTMLElement | null): void => {
    detach?.();
    detach = undefined;
    cancelReassert();
    pendingMove = undefined;
    if (restoreFrame !== undefined) {
      (typeof cancelAnimationFrame === "function" ? cancelAnimationFrame : clearTimeout)(
        restoreFrame as never,
      );
      restoreFrame = undefined;
    }
    focus.attach(element);
    if (element === null) return;
    const detachEvents = attachDelegatedEvents(element, {
      keydown: handleKeyDown,
      click(event) {
        if (event.defaultPrevented) return;
        const cell = cellRefOf(event.target);
        const rowId =
          cell?.rowId ??
          asElement(event.target)
            ?.closest("[data-bmesh-row-id]")
            ?.getAttribute("data-bmesh-row-id");
        if (rowId === undefined || rowId === null || !(isDataRow(rowId) || isLine(rowId))) return;
        if (asElement(event.target)?.closest('[role="columnheader"]')) return;
        if (isInteractive(event.target)) return;
        rowClick(rowId, event);
      },
      dblclick(event) {
        const cell = cellRefOf(event.target);
        if (cell === undefined || isInteractive(event.target)) return;
        const line = isLine(cell.rowId);
        if (!line && !isDataRow(cell.rowId)) return;
        const seams = editSeamsOf(api);
        if (!line && seams.hasController() && seams.canEdit(cell.rowId, cell.columnId)) {
          seams.activate(cell.rowId, cell.columnId, "dblclick");
          return;
        }
        interactionOf(api).emitRowDoubleClick(cell);
      },
      contextmenu(event) {
        const element = asElement(event.target);
        if (element?.closest('[role="columnheader"]')) return; // the header cell handles it
        const cell = cellRefOf(event.target);
        if (cell === undefined) return;
        if (element !== null && api.getRenderRow(cell.rowId)?.kind === "group") {
          const target = focus.adopt(element);
          if (target !== undefined) focus.moveTo(target, { scroll: false });
          const box = focus.grid()?.contains(element) ? element.getBoundingClientRect() : undefined;
          const handled = api._notifyContextMenu({
            target: "group",
            rowId: cell.rowId,
            anchor: {
              x: event.clientX,
              y: event.clientY,
              width: box?.width ?? 0,
              height: box?.height ?? 0,
            },
          });
          if (handled) event.preventDefault();
          return;
        }
        if (!isDataRow(cell.rowId)) return;
        const selection = api.getSnapshot().selection;
        if (
          policy().contextMenuSelection === "select-if-unselected" &&
          !(selection.kind === "explicit" ? selection.rowIds.has(cell.rowId) : true)
        ) {
          api.setSelection(replaceRowSelection(selection, cell.rowId));
        }
        const cellElement = focus.elementOf({ kind: "cell", ...cell });
        const rect = cellElement?.getBoundingClientRect();
        focus.moveTo({ kind: "cell", ...cell }, { scroll: false });
        const handled = api._notifyContextMenu({
          target: "cell",
          rowId: cell.rowId,
          columnId: cell.columnId,
          anchor: {
            x: event.clientX,
            y: event.clientY,
            width: rect?.width ?? 0,
            height: rect?.height ?? 0,
          },
        });
        if (handled) event.preventDefault();
      },
      pointerdown(event) {
        dropMove(); // the click decides where focus goes
        const cell = cellRefOf(event.target);
        if (cell) pointerDown(cell, event);
      },
      pointermove(event) {
        if (!pending) return;
        const cell = cellRefOf(event.target);
        if (cell) pointerMove(cell, event);
      },
      pointerup(event) {
        const cell = cellRefOf(event.target);
        if (cell) pointerUp(cell);
        else pending = undefined;
      },
      pointercancel() {
        pending = undefined;
      },
      copy(event) {
        const element = asElement(event.target);
        if (element?.closest(`${EDITOR},input,textarea,[contenteditable="true"]`)) return;
        event.preventDefault();
        copySelection();
      },
      focusin(event) {
        hadFocus = true;
        const element = asElement(event.target);
        if (element !== null) focus.afterFocus(() => focusArrived(element));
      },
      focusout(event) {
        const related = event.relatedTarget;
        if (related instanceof Node) {
          if (!element.contains(related)) hadFocus = false;
          return;
        }
        // No related target: focus went outside the document, or the focused element is being
        // removed (a row left the window). Decide once the commit is done.
        const target = asElement(event.target);
        setTimeout(() => {
          if (focus.grid() !== element) return;
          if (target !== null && !target.isConnected) {
            hadFocus = true;
            scheduleRestore();
          } else if (!focus.hasFocus()) {
            hadFocus = false;
          }
        }, 0);
      },
    });
    const unsubscribe = api.subscribe(scheduleRestore);
    // Rows mount after the publication (React commits, the row pool's frame): sweep each added
    // subtree so a nested control never becomes a second tab stop (INV-12).
    const observer =
      typeof MutationObserver === "undefined"
        ? undefined
        : new MutationObserver((records) => {
            const added: Node[] = [];
            for (const record of records) for (const node of record.addedNodes) added.push(node);
            if (added.length === 0) return;
            focus.sweepNested(added);
            // A keyboard target that waited for its row: focus it as soon as it mounts.
            if (pendingMove !== undefined || focus.isAwaiting()) scheduleRestore();
          });
    observer?.observe(element, { childList: true, subtree: true });
    detach = () => {
      observer?.disconnect();
      detachEvents();
      unsubscribe();
    };
  };

  return {
    attachGrid,
    focus,
    onViewportKeyDown: (event) => handleKeyDown(event),
    onRowClick: (rowId, event) => rowClick(rowId, event),
    onCellPointerDown: (cell, event) => pointerDown(cell, event),
    onCellPointerMove: (cell, event) => pointerMove(cell, event),
    onCellPointerUp: (cell) => pointerUp(cell),
    onCellPointerCancel: () => {
      pending = undefined;
    },
  };
};
