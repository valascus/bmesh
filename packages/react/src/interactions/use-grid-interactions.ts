/**
 * The grid's command executor (master plan §8.17, §8.20, D-22). One set of delegated listeners on
 * the Grid element (`delegated-events.ts`) feeds the pure key map (`keyboard-map.ts`) and the
 * click policy; the roving focus controller (`focus-controller.ts`) moves focus imperatively.
 */
import {
  attachedEditSeamsOf,
  cancelRange,
  interactionOf,
  resolveInteractionOptions,
  type CellRef,
  type GridApi,
  type GridSnapshot,
  type RangeSelection,
  type RenderRow,
  type ResolvedInteractionOptions,
} from "@bmesh/core";
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent, PointerEvent } from "react";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { offsetOutside } from "../components/body/retained-rows";
import { mainPrefixOf } from "../components/horizontal-window";
import { gridOptionsOf } from "../hooks/grid-options";
import { buildTsvForRange } from "./copy-tsv";
import { cssEscape } from "./css-escape";
import { attachDelegatedEvents, frameClock } from "./delegated-events";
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
import { formatLiveAnnouncement, type LiveAnnouncement } from "./live-announcements";
import { createRangeDrag } from "./range-drag";
import {
  extendCellRange,
  extendRowSelection,
  replaceRowSelection,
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

/** An off-window keyboard move scrolls to its target again after this long without a change… */
const MOVE_REASSERT_QUIET_MS = 100;
/** …and is dropped this long after the key press if the target is still scrolled out of view. */
const MOVE_REASSERT_LIMIT_MS = 1_000;

/** Inner controls of a cell (also counted when forced to `tabIndex=-1`). */
const INNER_CONTROL = "a[href],button,input,select,textarea,[data-bmesh-interactive]";
/** The controls that widget mode reaches: a chevron acts for its cell instead. */
const WIDGET_CONTROL = `:is(${INNER_CONTROL}):not(${GROUP_TOGGLE})`;
const CHECKBOX = 'input[type="checkbox"]';
const EDITOR = "[data-bmesh-editor]";
const MENU = '[role="menu"],[role="dialog"],[role="listbox"]';

const getNavigableRowIds = <TRow>(snapshot: GridSnapshot<TRow>): readonly string[] => {
  if (snapshot.rows.length === 0) return snapshot.rowIdByIndex;
  return snapshot.rows.flatMap((row) =>
    row.kind === "detail" || row.kind === "placeholder" ? [] : [row.rowId],
  );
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
    get count() {
      return rows.size();
    },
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

type DetailInteractionApi<TRow> = GridApi<TRow> & { toggleDetail?: (rowId: string) => unknown };

const isDetailExpanded = <TRow>(api: GridApi<TRow>, rowId: string): boolean =>
  api.getSnapshot().rows.some((row) => row.kind === "detail" && row.parentRowId === rowId) ||
  api.getState().expandedDetail.includes(rowId);

const selectedRangeForCopy = <TRow>(api: GridApi<TRow>): RangeSelection | undefined => {
  const snapshot = api.getSnapshot();
  if (snapshot.cellRanges?.[0]) return snapshot.cellRanges[0];
  const focused = snapshot.focusedCell;
  if (!focused) return undefined;
  return { anchor: focused, focus: focused };
};

const hasMultiCellRange = (ranges: readonly RangeSelection[] | undefined): boolean =>
  (ranges ?? []).some(
    (range) =>
      range.anchor.rowId !== range.focus.rowId || range.anchor.columnId !== range.focus.columnId,
  );

/** Cells cannot be selected as text, so this is text around them. */
const isTextSelected = (): boolean => `${getSelection() ?? ""}` !== "";

const asElement = (target: EventTarget | null): Element | null =>
  target !== null && typeof (target as Element).closest === "function" ? (target as Element) : null;

/** Where a menu opens: at the pointer, with the size of the element under it. */
const pointerAnchor = (event: { clientX: number; clientY: number }, element: Element | null) => {
  const { width = 0, height = 0 } = element?.getBoundingClientRect() ?? {};
  return { x: event.clientX, y: event.clientY, width, height };
};

const cellOf = ({ rowId, columnId }: CellRef): CellRef => ({ rowId, columnId });

export const interactionPolicyOf = <TRow>(api: GridApi<TRow>): ResolvedInteractionOptions<TRow> =>
  resolveInteractionOptions(gridOptionsOf(api).get("interaction"));

/** The rule of the app for a gesture on this row, asked at the gesture: by mouse, key or checkbox. */
export const mayTick = <TRow>(api: GridApi<TRow>, rowId: string): boolean => {
  const { isRowSelectable } = interactionPolicyOf(api);
  const row = isRowSelectable && api.getRow(rowId);
  return !row || isRowSelectable!(row);
};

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
  let detach: (() => void) | undefined;

  /** The next publication only says where the DOM focus already is: nothing to restore after it. */
  let isRecording = false;
  /** `hasFocus`: the DOM focus is on the cell, so the grid need not ask for it. */
  const recordFocus = (rowId: string, columnId: string, hasFocus: boolean): void => {
    const focused = api.getSnapshot().focusedCell;
    if (focused?.rowId === rowId && focused.columnId === columnId) return;
    isRecording = hasFocus;
    if (hasFocus) api.focusCell(rowId, columnId, true);
    else api.focusCell(rowId, columnId);
    isRecording = false;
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
    goTo: (rowId, columnId) => goTo(api._displayRows().indexOf(rowId) ?? -1, columnId),
  });

  const announce = (message: string): void => optionsRef.current.onAnnounce?.(message);
  const policy = (): ResolvedInteractionOptions<TRow> => interactionPolicyOf(api);
  const selectTo = (rowId: string): void => {
    if (!extendRowSelection(api, rowId, policy().rangeLimit)) return;
    announce(formatLiveAnnouncement({ kind: "rangeResolving" }, api.getSnapshot()));
  };

  const copySelection = (): void => {
    const told = (message: string) => void (disposedRef.current || announce(message));
    if (api.copyCells) return void api.copyCells({ announce: told });
    const range = selectedRangeForCopy(api);
    const snapshot = api.getSnapshot();
    const say = (what: LiveAnnouncement<TRow>) => told(formatLiveAnnouncement(what, snapshot));
    if (!range) return say({ kind: "copyEmpty" });
    const result = buildTsvForRange({ api, snapshot, range });
    if (!result.ok) return say({ kind: "copyBlocked" });
    // A checkbox alone is nothing to copy either.
    if (result.cellCount + result.skippedRowCount === 0) return say({ kind: "copyEmpty" });
    navigator.clipboard?.writeText(result.tsv).then(
      () => say({ ...result, kind: "copiedCells" }),
      () => {
        // Clipboard permission denied or document not focused: nothing was copied.
      },
    );
  };

  /** §8.4.11: every matching row in one step; the loaded rows when that cannot be done (a search). */
  const selectAllMatching = (): void => {
    if (api.getCapabilities().selectAllAcrossPages && api.selectAllMatching().ok) return;
    const rowIds = api.getLoadedRowIds();
    api.selectRows(rowIds, { replace: true, anchorId: rowIds[0]! });
  };

  // ── Focus context ──

  const controlKeys = (): string[] => {
    const keys: string[] = [];
    // State rows are children of the Grid element: no query over every cell on each key.
    for (let row = focus.grid()?.firstElementChild; row; row = row.nextElementSibling) {
      const key = row.getAttribute("data-bmesh-state");
      if (key && key !== "loading" && row.querySelector("[data-bmesh-state-cell]")) keys.push(key);
    }
    return keys;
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

  /** `row`: the row of a body cell. */
  const rowKindOf = (target: FocusTarget, row: RenderRow<TRow> | undefined): FocusRowKind => {
    if (target.kind === "header") return "header";
    if (target.kind === "control-row") return "control";
    if (row?.kind === "group") return "group";
    // A child-rows status row is a one-cell control row: Enter runs "Try again".
    if (row?.kind === "child") return row.status === undefined ? "child" : "control";
    return "data";
  };

  // ── Moves to a cell that is not drawn (§8.20: the target scrolls in; one window is fetched) ──
  /**
   * Where the keys say the user is, while that cell is not drawn. DOM focus and the grid's focused
   * cell stay on the old cell until it is: that row stays mounted, so every key reaches the grid.
   */
  interface PendingMove {
    /** -1: the header. */
    readonly index: number;
    /** The row or loading slot: it keeps its place when groups above change size. */
    slot?: string | undefined;
    readonly columnId: string;
    /** The cell a range grows from (Shift). */
    readonly from: CellRef | undefined;
    /** Keys that act on the cell, and all keys after them: they run once it is drawn. */
    readonly keys: KeyEventLike[];
    /** `Date.now()` after which the move is dropped instead of re-asserted. */
    readonly expiresAt: number;
  }
  let pendingMove: PendingMove | undefined;
  let reassertTimer: ReturnType<typeof setTimeout> | undefined;

  /** The move cannot be done, or the focus went elsewhere: the keys that wait for it go too. */
  const dropMove = (): void => {
    if (pendingMove === undefined) return;
    pendingMove = undefined;
    clearTimeout(reassertTimer);
    scheduleRestore();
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
    clearTimeout(reassertTimer);
    reassertTimer = setTimeout(() => {
      settlePendingMove(); // arms again while the cell is not drawn
      scrollToPendingMove();
    }, MOVE_REASSERT_QUIET_MS);
  };

  const scrollerOf = (): HTMLElement | null | undefined =>
    focus.grid()?.querySelector<HTMLElement>(".bmesh-viewport");
  /** Before the columns scroll: the scroller keeps the keys in the grid. */
  const keepFocusInGrid = (): void => {
    if (focus.hasFocus()) scrollerOf()?.focus({ preventScroll: true });
  };
  const isRtl = (): boolean => focus.grid()?.closest("[dir]")?.getAttribute("dir") === "rtl";

  /** Scrolls the cell in, so that it mounts. An axis that is in view stays put: its block loads. */
  const scrollToPendingMove = (): void => {
    if (pendingMove === undefined) return;
    const scroller = scrollerOf();
    if (!scroller) {
      dropMove();
      return;
    }
    const { columnId, expiresAt } = pendingMove;
    const index = pendingIndex(pendingMove) ?? -1;
    const snapshot = api.getSnapshot();
    const { rows, renderRowMetrics: metrics } = snapshot;
    const { rowHeight, containerHeight, containerWidth } = snapshot.viewport;
    const first = snapshot.rowsStartIndex ?? 0;
    const start = snapshot.rowsStartOffset ?? 0;
    const inside = metrics?.offsets[index - first];
    const height = metrics?.totalHeight ?? rows.length * rowHeight;
    const top =
      inside === undefined
        ? offsetOutside(index, { first, count: rows.length, start, height }, rowHeight)
        : start + inside;
    const visible = scroller.clientHeight || containerHeight;
    const y = top - scroller.scrollTop;
    if (index >= 0 && (y <= -rowHeight || y >= visible)) {
      if (Date.now() >= expiresAt) {
        dropMove();
        return;
      }
      scroller.scrollTop = y < 0 ? top : top + rowHeight - visible;
    }
    // Undefined, so in view, for a pinned column.
    const x = mainPrefixOf(snapshot.columnLayout).offsets[columnId]!;
    const beyond = x - Math.abs(scroller.scrollLeft);
    if (beyond < 0 || (containerWidth && beyond >= containerWidth)) {
      // The focused cell can leave the column window: the scroller keeps the keys in the grid.
      keepFocusInGrid();
      scroller.scrollLeft = isRtl() ? -x : x;
    }
  };

  /** Focuses the cell, or makes it the place that the next keys go on from until it is drawn. */
  const goTo = (index: number, columnId: string, from?: CellRef): void => {
    pendingMove = {
      index,
      columnId,
      from,
      keys: [],
      expiresAt: Date.now() + MOVE_REASSERT_LIMIT_MS,
    };
    settlePendingMove();
    if (pendingMove === undefined) return;
    const rows = api._displayRows();
    const id = rows.rowAt(index)?.rowId;
    if (id !== undefined && rows.indexOf(id) !== undefined) pendingMove.slot = id;
    scrollToPendingMove();
  };

  /** Focuses the cell of the pending move once it is drawn; then the keys that waited run. */
  const settlePendingMove = (): void => {
    if (pendingMove === undefined) return;
    const { columnId, from, keys } = pendingMove;
    const snapshot = api.getSnapshot();
    const index = pendingIndex(pendingMove);
    const model = bodyModelOf(api, snapshot);
    if (index === undefined || model.skips(index)) {
      dropMove(); // its group collapsed, or its block failed: focus stays where it is
      return;
    }
    const rowId = model.idAt(index);
    const target: FocusTarget =
      rowId === undefined ? { kind: "header", columnId } : { kind: "cell", rowId, columnId };
    if (from !== undefined && target.kind === "cell") {
      api.setCellRanges(extendCellRange(snapshot.cellRanges, cellOf(target), from));
    }
    // Tab can take the focus out of the grid meanwhile: then only the tab stop moves.
    if ((index >= 0 && rowId === undefined) || !focus.moveTo(target, { focus: focus.hasFocus() })) {
      // A hidden column never mounts.
      if (getVisibleColumnIds(snapshot).includes(columnId)) armReassert();
      else dropMove();
      return;
    }
    pendingMove = undefined;
    clearTimeout(reassertTimer);
    if (rowId !== undefined) api._notifyRowFocus(rowId, "keyboard");
    // A key may open a panel or an editor: what follows was not meant for the grid any more.
    for (const event of keys) if (focus.hasFocus()) press(event);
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
    at: number,
  ): void => {
    // The key map gives a command on a row only for a body cell.
    const { rowId, columnId } = target as CellRef;
    switch (command.type) {
      case "move": {
        const row = command.row - controls.length;
        const index = row < 0 ? row : landingOf(model, row, at);
        const rowKey = controls[controls.length + index];
        const nextColumnId = columnIds[command.column];
        if (rowKey !== undefined) {
          dropMove();
          focus.moveTo({ kind: "control-row", rowKey });
        } else if (nextColumnId !== undefined) {
          const from = command.extend && target.kind === "cell" ? cellOf(target) : undefined;
          goTo(Math.max(-1, index), nextColumnId, from);
        }
        return;
      }
      case "sort":
        element?.dispatchEvent(
          new MouseEvent("click", { bubbles: true, cancelable: true, shiftKey: command.multi }),
        );
        return;
      case "select-all": {
        element?.querySelector<HTMLElement>(CHECKBOX)?.click();
        return;
      }
      case "select-all-matching":
        selectAllMatching();
        return;
      case "toggle-row-selection":
        if (isSelectable(rowId)) toggleRowSelection(api, rowId);
        return;
      case "toggle-group-selection":
        element?.closest("[data-bmesh-row-id]")?.querySelector<HTMLElement>(CHECKBOX)?.click();
        return;
      case "range-from-anchor":
        if (isSelectable(rowId)) selectTo(rowId);
        return;
      case "expand-group":
      case "collapse-group":
      case "toggle-group":
        api.toggleGroup(rowId);
        return;
      case "focus-parent-group": {
        const parentId = api._parentGroupId(rowId);
        if (parentId !== undefined) goTo(model.indexOf(parentId), columnId);
        return;
      }
      case "toggle-children":
        api.toggleChildren(rowId);
        return;
      case "toggle-detail":
        (api as DetailInteractionApi<TRow>).toggleDetail?.(rowId);
        return;
      case "edit":
        attachedEditSeamsOf(api)?.activate(rowId, columnId, command.trigger);
        return;
      case "enter-widget":
        focus.enterWidget();
        return;
      case "exit-widget":
        focus.exitWidget();
        return;
      case "open-row":
        interactionOf(api).setOpenRow(rowId, "enter");
        return;
      case "run-control":
        element?.querySelector<HTMLElement>(INNER_CONTROL)?.click();
        return;
      case "copy":
        copySelection();
        return;
      case "escape": {
        if (snapshot.rangeResolving) {
          cancelRange(api);
          announce(formatLiveAnnouncement({ kind: "rangeFailed" }, snapshot));
          return;
        }
        if ((snapshot.cellRanges?.length ?? 0) > 0) api.setCellRanges([]);
        else if (command.clear === "range-then-selection") api.clearSelection();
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
          api._notifyContextMenu(
            api.getRenderRow(rowId)?.kind === "group"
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
    if (!event.defaultPrevented) press(event, asElement(event.target));
  };

  /** `element` has the DOM focus. */
  const press = (
    event: KeyEventLike,
    element = focus.grid()?.ownerDocument.activeElement ?? null,
  ): void => {
    if (isInside(element, `${EDITOR},${MENU}`)) return;
    // A control outside any roving cell (app chrome, a portal) owns its keys.
    if (element && isInside(element, INNER_CONTROL) && !targetOfElement(element)) return;
    const waiting = pendingMove;
    const waitingIndex = waiting && pendingIndex(waiting);
    // A slot without a row counts as a data row: that decides which keys are the grid's.
    const target: FocusTarget | undefined =
      waiting === undefined || waitingIndex === undefined
        ? currentTarget(element)
        : waitingIndex < 0
          ? { kind: "header", columnId: waiting.columnId }
          : { kind: "cell", rowId: waiting.slot ?? "", columnId: waiting.columnId };
    if (target === undefined) return;
    const snapshot = api.getSnapshot();
    const model = bodyModelOf(api, snapshot);
    const columnIds = getVisibleColumnIds(snapshot);
    const controls = controlKeys();
    const renderRow = target.kind === "cell" ? api.getRenderRow(target.rowId) : undefined;
    const rowKind = rowKindOf(target, renderRow);
    const cellElement = focus.elementOf(target);
    const columnId = target.kind === "control-row" ? undefined : target.columnId;
    const at = target.kind === "cell" ? (waitingIndex ?? model.indexOf(target.rowId)) : -1;
    const rowIndex =
      target.kind === "header"
        ? -1
        : target.kind === "control-row"
          ? Math.max(0, controls.indexOf(target.rowKey))
          : controls.length + at;
    if (target.kind === "cell" && at < 0) return;
    // An editing package creates these: a grid without one does not bundle their runtime.
    const edit = attachedEditSeamsOf(api);
    const editState =
      target.kind === "cell" ? edit?.getCellEditState(target.rowId, target.columnId) : undefined;
    // Widget mode: focus is on a nested control of the active cell.
    const widgetMode =
      cellElement !== null &&
      element !== null &&
      element !== cellElement &&
      cellElement.contains(element) &&
      element.closest(GROUP_TOGGLE) === null;
    // What only some keys ask for is read when they do: an arrow key asks for next to none of it.
    const command = resolveKey(
      {
        rowKind,
        rowIndex,
        columnIndex: columnId === undefined ? 0 : Math.max(0, columnIds.indexOf(columnId)),
        rowCount: controls.length + model.count,
        columnCount: columnIds.length,
        viewportHeight: snapshot.viewport.containerHeight,
        rowHeight: snapshot.viewport.rowHeight,
        rtl: isRtl(),
        editorOpen: editState?.phase === "editing",
        menuOpen: false,
        widgetMode,
        selectionColumn: rowKind === "header" && cellElement?.querySelector(CHECKBOX) != null,
        get sortable() {
          const column = api.getNormalizedColumns?.().find(({ id }) => id === columnId);
          return (
            column !== undefined &&
            (column.kind !== "schema" ||
              (column.column as { sortable?: boolean }).sortable !== false)
          );
        },
        editable:
          target.kind === "cell" &&
          rowKind === "data" &&
          edit?.hasController() === true &&
          edit.canEdit(target.rowId, target.columnId),
        get innerControls() {
          return cellElement?.querySelectorAll(WIDGET_CONTROL).length ?? 0;
        },
        treeToggle: cellElement?.querySelector("[data-bmesh-tree-toggle]") != null,
        get expanded() {
          return renderRow?.kind === "data" && renderRow.tree !== undefined
            ? renderRow.tree.expanded
            : renderRow?.kind === "group"
              ? renderRow.expanded
              : target.kind === "cell" && isDetailExpanded(api, target.rowId);
        },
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
    // Text that is selected on the page is what the user means: the browser copies it.
    if (command.type === "copy" && isTextSelected()) return;
    if (command.type === "none") {
      // Tab leaves the grid: make sure no nested control is a stop before the browser moves on.
      if (event.key === "Tab") {
        focus.sweepNested();
        focus.ensureTabStop();
      }
      return;
    }
    event.preventDefault();
    // While a move waits for its cell, a key that only moves goes on from where that move goes. Any
    // other key needs the cell, and so do the keys after it.
    if (
      waiting !== undefined &&
      (waiting.keys.length > 0 ||
        waiting.from !== undefined ||
        event.shiftKey ||
        !/^(Arrow[UD]|Page|Home|End)/.test(event.key))
    ) {
      waiting.keys.push(event);
      settlePendingMove();
    } else
      runCommand(command, target, event, snapshot, model, columnIds, controls, cellElement, at);
  };

  // ── Pointer and click ──

  const cellRefOf = (eventTarget: EventTarget | null): CellRef | undefined => {
    const element = asElement(eventTarget);
    const resolved = element === null ? undefined : targetOfElement(element);
    return resolved?.target.kind === "cell" ? cellOf(resolved.target) : undefined;
  };

  const isInteractive = (eventTarget: EventTarget | null): boolean => {
    return isInside(asElement(eventTarget), policy().interactiveSelector);
  };

  const isDataRow = (rowId: string): boolean => {
    const kind = api.getRenderRow(rowId)?.kind as string | undefined;
    return kind === undefined || kind === "data";
  };
  const isSelectable = (rowId: string): boolean => isDataRow(rowId) && mayTick(api, rowId);
  /** A child row: it opens like a data row, but is never selected or edited. */
  const isLine = (rowId: string): boolean => {
    const row = api.getRenderRow(rowId);
    return row?.kind === "child" && row.status === undefined;
  };

  const rowClick = (rowId: string, event: ClickEventLike): void => {
    const snapshot = api.getSnapshot();
    const { rowClick: click } = policy();
    const mode = click === "open" || isSelectable(rowId) ? click : "none";
    if (mode === "open") {
      // §8.17.1 exclusions: Shift, double-click, interactive target, a multi-cell range.
      if (!event.shiftKey && event.detail <= 1 && !hasMultiCellRange(snapshot.cellRanges)) {
        interactionOf(api).setOpenRow(rowId, "click");
      }
    } else if (mode === "replace") {
      if (event.shiftKey) selectTo(rowId);
      else if (event.ctrlKey || event.metaKey) toggleRowSelection(api, rowId);
      else replaceRowSelection(api, rowId);
    } else if (mode === "toggle") {
      toggleRowSelection(api, rowId);
    }
    api._notifyRowClick(rowId, {
      shift: event.shiftKey,
      ctrl: event.ctrlKey,
      meta: event.metaKey,
      alt: event.altKey,
    });
  };

  const queryKeyNow = () =>
    (api.getSnapshot().queryState as { readonly viewQueryKey?: string } | undefined)?.viewQueryKey;
  /** The query of the last press. */
  let pressedIn: string | undefined;
  const drag = createRangeDrag({
    grid: focus.grid,
    scroller: scrollerOf,
    rowHeight: () => api.getSnapshot().viewport.rowHeight,
    cellOf(target) {
      const cell = cellRefOf(target);
      // A slot whose row is still loading has another id once it is here.
      return cell && api.getRenderRow(cell.rowId)?.kind !== "placeholder" ? cell : undefined;
    },
    extend(anchor, cell) {
      // The rows under the pointer became other ones: a range between them was not meant.
      if (queryKeyNow() !== pressedIn) drag.stop();
      else api.setCellRanges([{ anchor, focus: cell }]);
    },
    beforeScrollX: keepFocusInGrid,
    ended: () => scheduleRestore(),
    release(anchor, end) {
      api.setCellRanges([{ anchor, focus: end }]);
      focus.moveTo({ kind: "cell", ...end }, { scroll: false });
    },
  });
  const pointerDown = (
    cell: CellRef,
    event: {
      readonly pointerType: string;
      readonly target: EventTarget | null;
      readonly clientX: number;
      readonly clientY: number;
      readonly shiftKey: boolean;
    },
  ): void => {
    if (event.pointerType === "touch" || isInteractive(event.target)) return;
    if (api.getRenderRow(cell.rowId)?.kind === "group") return; // a group row starts no range
    getSelection()?.removeAllRanges(); // a press on a cell does not end it by itself
    // Shift+click moves the end of the range that is there, or takes it from the focused cell.
    const { cellRanges, focusedCell } = api.getSnapshot();
    const from = event.shiftKey ? (cellRanges?.[0]?.anchor ?? focusedCell) : undefined;
    const isFrom = from && api.getRenderRow(from.rowId)?.kind !== "group";
    pressedIn = queryKeyNow();
    drag.start(isFrom ? cellOf(from) : cell, event, cell);
  };
  // Restore after structure changes (INV-12), coalesced to one check per frame.
  let restoreFrame: number | undefined;
  /** The element of the grid with the DOM focus, or the last one until it is clear why it lost it. */
  let focused: Element | null = null;
  let sweptRows: unknown;
  let sweptStart: number | undefined;
  const scheduleRestore = (): void => {
    if (restoreFrame !== undefined || focus.grid() === null) return;
    restoreFrame = frameClock.request(() => {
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
      // The DOM focus stays until the cell is drawn, or the range is dragged out.
      if (pendingMove !== undefined || drag.isActive()) return;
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
      if (focus.hasFocus()) focus.restoreAfterStructureChange();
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
    dropMove();
    if (restoreFrame !== undefined) {
      frameClock.cancel(restoreFrame);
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
        const edit = attachedEditSeamsOf(api);
        if (!line && edit?.hasController() && edit.canEdit(cell.rowId, cell.columnId)) {
          edit.activate(cell.rowId, cell.columnId, "dblclick");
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
          const box = focus.grid()?.contains(element) ? element : null;
          const handled = api._notifyContextMenu({
            target: "group",
            rowId: cell.rowId,
            anchor: pointerAnchor(event, box),
          });
          if (handled) event.preventDefault();
          return;
        }
        if (!isDataRow(cell.rowId)) return;
        if (
          policy().contextMenuSelection === "select-if-unselected" &&
          isSelectable(cell.rowId) &&
          !api.isRowSelected(cell.rowId)
        ) {
          replaceRowSelection(api, cell.rowId);
        }
        const cellElement = focus.elementOf({ kind: "cell", ...cell });
        const anchor = pointerAnchor(event, cellElement);
        focus.moveTo({ kind: "cell", ...cell }, { scroll: false });
        const handled = api._notifyContextMenu({ target: "cell", ...cell, anchor });
        if (handled) event.preventDefault();
      },
      pointerdown(event) {
        dropMove(); // the click decides where focus goes
        const cell = cellRefOf(event.target);
        if (cell) pointerDown(cell, event);
      },
      copy(event) {
        const element = asElement(event.target);
        if (element?.closest(`${EDITOR},input,textarea,[contenteditable="true"]`)) return;
        if (isTextSelected()) return;
        event.preventDefault();
        copySelection();
      },
      focusin(event) {
        const element = (focused = asElement(event.target));
        if (element !== null) focus.afterFocus(() => focusArrived(element));
      },
      focusout(event) {
        const related = event.relatedTarget;
        if (related !== null) {
          if (!element.contains(related as Node)) focused = null;
          return;
        }
        // No related target: focus went outside the document, or a commit takes the element out of
        // the document (the observer below puts the focus back, before this timer).
        setTimeout(() => {
          if (!focus.hasFocus()) focused = null;
        }, 0);
      },
    });
    const unsubscribe = api.subscribe(() => {
      // One publication only: a listener of the app may publish something else from inside it.
      if (isRecording) isRecording = false;
      else scheduleRestore();
      // R-PRO-04: a range ends with the column of a corner, and when a group opens or closes.
      const snapshot = api.getSnapshot();
      const isCut = snapshot.cellRanges?.some(({ anchor, focus: end }) =>
        [anchor, end].some(({ columnId }) => !getVisibleColumnIds(snapshot).includes(columnId)),
      );
      if (isCut) api.setCellRanges([]);
    });
    const unsubscribeRange = [
      api.events.groupExpansionChange.subscribe(() => api.setCellRanges([])),
      api.events.cellRangesChange.subscribe(({ cellRanges }) => {
        if (cellRanges.length === 0) drag.stop();
      }),
    ];
    // Rows mount after the publication (React commits, the row pool's frame): sweep each added
    // subtree so a nested control never becomes a second tab stop (INV-12).
    const observer =
      typeof MutationObserver === "undefined"
        ? undefined
        : new MutationObserver((records) => {
            const added: Node[] = [];
            for (const record of records) {
              added.push(...record.addedNodes);
              // A commit that removes the focused row, or moves it (it leaves the drawn rows), drops
              // the focus to the page. Back at once: the next key can come before the next frame.
              for (const node of record.removedNodes) {
                const { activeElement, body } = element.ownerDocument;
                if (activeElement !== body || !node.contains(focused)) continue;
                const back = focused!.isConnected ? (focused as HTMLElement) : scrollerOf();
                back?.focus({ preventScroll: true });
                scheduleRestore();
              }
            }
            if (added.length === 0) return;
            focus.sweepNested(added);
            // A keyboard target that waited for its row: focus it as soon as it mounts.
            if (pendingMove !== undefined) scheduleRestore();
          });
    observer?.observe(element, { childList: true, subtree: true });
    detach = () => {
      observer?.disconnect();
      detachEvents();
      unsubscribe();
      for (const off of unsubscribeRange) off();
      drag.stop();
    };
  };

  return {
    attachGrid,
    focus,
    onViewportKeyDown: handleKeyDown,
    onRowClick: rowClick,
    onCellPointerDown: pointerDown,
    onCellPointerMove: (cell, { nativeEvent }) => drag.move(nativeEvent, cell),
    onCellPointerUp: drag.up,
    onCellPointerCancel: drag.stop,
  };
};
