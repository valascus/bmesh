import type { CellRef, GridApi, RangeSelection, Selection } from "@bmesh/core";
import type { KeyboardEvent, MouseEvent, PointerEvent } from "react";
import { useEffect, useMemo, useRef } from "react";
import { buildTsvForRange } from "./copy-tsv";
import { cssEscape } from "./css-escape";
import {
  formatBlockedCopyAnnouncement,
  formatCopiedCellsAnnouncement,
  formatLiveAnnouncement,
} from "./live-announcements";
import {
  clearSelectionWithEscape,
  dragRangeSelection,
  extendRangeSelection,
  extendRowSelection,
  replaceRowSelection,
  startRangeSelection,
  toggleRowSelection,
} from "./selection-reducer";
import { getVisibleCellNavigationTarget, getVisibleColumnIds } from "./visible-cell-navigation";

export interface UseGridInteractionsOptions {
  hasDetailRows?: boolean;
  onAnnounce?: (message: string) => void;
}

export interface GridInteractionHandlers {
  onViewportKeyDown(event: KeyboardEvent<HTMLElement>): void;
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

const interactiveSelector = ["button", "a", "input", "textarea", "select", '[role="button"]'].join(
  ",",
);

const isInteractiveTarget = (target: EventTarget | null): boolean =>
  target instanceof Element && target.closest(interactiveSelector) !== null;

const firstLoadedCell = <TRow>(api: GridApi<TRow>): CellRef | undefined => {
  const snapshot = api.getSnapshot();
  const rowId = snapshot.rowIdByIndex[0];
  const columnId = getVisibleColumnIds(snapshot)[0];
  if (rowId === undefined || columnId === undefined) return undefined;
  return { rowId, columnId };
};

const focusedOrFirstLoadedCell = <TRow>(api: GridApi<TRow>): CellRef | undefined =>
  api.getSnapshot().focusedCell ?? firstLoadedCell(api);

const selectableDataRowIds = <TRow>(api: GridApi<TRow>): string[] => {
  const snapshot = api.getSnapshot();
  if (snapshot.rows.length === 0) return [...snapshot.rowIdByIndex];
  return snapshot.rows.flatMap((row) => (row.kind === "data" ? [row.rowId] : []));
};

type DetailInteractionApi<TRow> = GridApi<TRow> & {
  toggleDetail?: (rowId: string) => unknown;
};

const isDetailExpanded = <TRow>(api: GridApi<TRow>, rowId: string): boolean => {
  const snapshot = api.getSnapshot();
  if (
    snapshot.rows.some((row) => row.kind === "detail" && row.parentRowId === rowId) ||
    api.getState().expandedDetail.includes(rowId)
  ) {
    return true;
  }
  return false;
};

const toggleDetail = <TRow>(api: GridApi<TRow>, rowId: string): boolean => {
  const detailApi = api as DetailInteractionApi<TRow>;
  if (typeof detailApi.toggleDetail !== "function") return false;
  detailApi.toggleDetail(rowId);
  return true;
};

const setExplicitSelection = <TRow>(api: GridApi<TRow>, selection: Selection<TRow>): void => {
  api.setSelection(selection);
};

const selectedRangeForCopy = <TRow>(api: GridApi<TRow>): RangeSelection | undefined => {
  const snapshot = api.getSnapshot();
  if (snapshot.selection.kind === "explicit" && snapshot.selection.ranges?.[0]) {
    return snapshot.selection.ranges[0];
  }
  const focused = snapshot.focusedCell;
  if (!focused) return undefined;
  return { anchor: focused, focus: focused };
};

export const useGridInteractions = <TRow>(
  api: GridApi<TRow>,
  options: UseGridInteractionsOptions = {},
): GridInteractionHandlers => {
  const pendingPointerRangeRef = useRef<PendingPointerRange | undefined>(undefined);
  // Latest options without changing the handlers' identity: rows and cells are memoised on it.
  const optionsRef = useRef(options);
  optionsRef.current = options;

  // INV-13: async work (the clipboard promise) must not touch the app after unmount.
  const disposedRef = useRef(false);
  useEffect(() => {
    disposedRef.current = false;
    return () => {
      disposedRef.current = true;
    };
  }, []);

  return useMemo(() => createHandlers(api, optionsRef, pendingPointerRangeRef, disposedRef), [api]);
};

const createHandlers = <TRow>(
  api: GridApi<TRow>,
  optionsRef: { readonly current: UseGridInteractionsOptions },
  pendingPointerRangeRef: { current: PendingPointerRange | undefined },
  disposedRef: { readonly current: boolean },
): GridInteractionHandlers => {
  const announce = (message: string): void => {
    optionsRef.current.onAnnounce?.(message);
  };

  const copySelection = (event: KeyboardEvent<HTMLElement>): void => {
    const range = selectedRangeForCopy(api);
    if (!range) {
      event.preventDefault();
      const emptySnapshot = api.getSnapshot();
      announce(
        formatLiveAnnouncement(
          { kind: "copyEmpty" },
          { messages: emptySnapshot.messages, locale: emptySnapshot.locale },
        ),
      );
      return;
    }
    event.preventDefault();
    const snapshot = api.getSnapshot();
    const result = buildTsvForRange({ api, snapshot, range });
    if (!result.ok) {
      announce(
        formatBlockedCopyAnnouncement({ messages: snapshot.messages, locale: snapshot.locale }),
      );
      return;
    }
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(result.tsv).then(
        () => {
          if (disposedRef.current) return;
          const copied = formatCopiedCellsAnnouncement(result.cellCount, {
            messages: snapshot.messages,
            locale: snapshot.locale,
            ...(result.skippedRowCount !== undefined
              ? { skippedRowCount: result.skippedRowCount }
              : {}),
          });
          announce(copied);
        },
        () => {
          // Clipboard permission denied or document not focused: nothing was copied, so there is
          // nothing to announce. Swallowed so it never becomes an unhandled rejection.
        },
      );
    }
  };

  return {
    onViewportKeyDown(event) {
      if (event.target !== event.currentTarget && isInteractiveTarget(event.target)) return;
      const isModifier = event.ctrlKey || event.metaKey;
      const key = event.key;

      if (isModifier && key.toLowerCase() === "a") {
        event.preventDefault();
        const snapshot = api.getSnapshot();
        const rowIds = selectableDataRowIds(api);
        const sel = snapshot.selection;
        const allLoadedSelected =
          sel.kind === "explicit" && rowIds.length > 0 && rowIds.every((id) => sel.rowIds.has(id));
        const alreadyAllMatching = sel.kind === "all-matching";
        if (allLoadedSelected || alreadyAllMatching) {
          if (api.getCapabilities().selectAllAcrossPages) {
            api.selectAllMatching();
          }
          // No capability: second press is a no-op (stay on the loaded explicit set).
          return;
        }
        const current = sel.kind === "explicit" ? sel : undefined;
        setExplicitSelection(api, {
          kind: "explicit",
          rowIds: new Set(rowIds),
          ...(current?.ranges ? { ranges: current.ranges } : {}),
          ...(rowIds[0] ? { rowAnchorId: rowIds[0] } : {}),
        });
        return;
      }

      if (isModifier && key.toLowerCase() === "c") {
        copySelection(event);
        return;
      }

      if (key === "Escape") {
        event.preventDefault();
        setExplicitSelection(api, clearSelectionWithEscape(api.getSnapshot().selection));
        return;
      }

      if (key === "ContextMenu" || (event.shiftKey && key === "F10")) {
        event.preventDefault();
        const focused = focusedOrFirstLoadedCell(api);
        if (!focused) return;
        const target = event.currentTarget;
        // Scope the lookup to the focused row so the anchor is the focused cell, not the first
        // row's cell for that column. Escape both ids since row/column ids are user-controlled.
        const rowSelector = `[data-bmesh-row-id="${cssEscape(focused.rowId)}"]`;
        const cellElement =
          target.querySelector<HTMLElement>(
            `${rowSelector} [data-bmesh-column-id="${cssEscape(focused.columnId)}"]`,
          ) ?? target.querySelector<HTMLElement>(rowSelector);
        const rect = (cellElement ?? target).getBoundingClientRect();
        api._notifyContextMenu({
          target: "cell",
          rowId: focused.rowId,
          columnId: focused.columnId,
          anchor: { x: rect.left, y: rect.bottom, width: rect.width, height: rect.height },
        });
        return;
      }

      if (
        key !== "ArrowUp" &&
        key !== "ArrowDown" &&
        key !== "ArrowLeft" &&
        key !== "ArrowRight" &&
        key !== "Home" &&
        key !== "End" &&
        key !== "PageUp" &&
        key !== "PageDown"
      ) {
        return;
      }

      const current = focusedOrFirstLoadedCell(api);
      if (!current) return;
      const snapshot = api.getSnapshot();
      const currentRenderRow = api.getRenderRow(current.rowId);
      if (currentRenderRow?.kind === "group") {
        const shouldExpand = key === "ArrowRight" && !currentRenderRow.expanded;
        const shouldCollapse = key === "ArrowLeft" && currentRenderRow.expanded;
        if (shouldExpand || shouldCollapse) {
          event.preventDefault();
          api.toggleGroup(current.rowId);
          return;
        }
      }
      if (currentRenderRow?.kind === "data") {
        const detailExpanded = isDetailExpanded(api, current.rowId);
        const shouldExpand =
          key === "ArrowRight" && !detailExpanded && optionsRef.current.hasDetailRows;
        const shouldCollapse = key === "ArrowLeft" && detailExpanded;
        if ((shouldExpand || shouldCollapse) && toggleDetail(api, current.rowId)) {
          event.preventDefault();
          return;
        }
      }
      const target = getVisibleCellNavigationTarget(snapshot, current, {
        key,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
      });
      if (!target) return;

      event.preventDefault();
      if (event.shiftKey) {
        setExplicitSelection(api, extendRangeSelection(snapshot.selection, target, current));
      }
      api.focusCell(target.rowId, target.columnId);
    },

    onRowClick(rowId, event) {
      const snapshot = api.getSnapshot();
      if (event.shiftKey) {
        setExplicitSelection(
          api,
          // Resolve the Shift-range against the full cache so the anchor can be outside the
          // mounted window; fall back to single-row replace when an endpoint is unresolvable.
          extendRowSelection(snapshot.selection, rowId, (anchorId, focusId) =>
            api.getRowRangeIds(anchorId, focusId),
          ),
        );
      } else if (event.ctrlKey || event.metaKey) {
        setExplicitSelection(api, toggleRowSelection(snapshot.selection, rowId));
      } else {
        setExplicitSelection(api, replaceRowSelection(snapshot.selection, rowId));
      }
      api._notifyRowClick(rowId, {
        shift: event.shiftKey,
        ctrl: event.ctrlKey,
        meta: event.metaKey,
        alt: event.altKey,
      });
    },

    onCellPointerDown(cell, event) {
      if (event.pointerType === "touch" || isInteractiveTarget(event.target)) return;
      pendingPointerRangeRef.current = {
        anchor: cell,
        startX: event.clientX,
        startY: event.clientY,
        dragging: false,
      };
    },

    onCellPointerMove(cell, event) {
      const pendingPointerRange = pendingPointerRangeRef.current;
      if (!pendingPointerRange) return;
      const dx = event.clientX - pendingPointerRange.startX;
      const dy = event.clientY - pendingPointerRange.startY;
      if (!pendingPointerRange.dragging && Math.hypot(dx, dy) <= 3) return;
      pendingPointerRange.dragging = true;
      setExplicitSelection(
        api,
        dragRangeSelection(api.getSnapshot().selection, pendingPointerRange.anchor, cell),
      );
    },

    onCellPointerUp(cell) {
      const pendingPointerRange = pendingPointerRangeRef.current;
      if (!pendingPointerRange) return;
      const rangeSelection = pendingPointerRange.dragging
        ? dragRangeSelection(api.getSnapshot().selection, pendingPointerRange.anchor, cell)
        : startRangeSelection(api.getSnapshot().selection, pendingPointerRange.anchor);
      pendingPointerRangeRef.current = undefined;
      setExplicitSelection(api, rangeSelection);
      api.focusCell(cell.rowId, cell.columnId);
    },

    onCellPointerCancel() {
      pendingPointerRangeRef.current = undefined;
    },
  };
};
