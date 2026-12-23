import { geometryOf, type GridApi } from "@bmesh/core";
import { useCallback } from "react";

/** Focuses the cell that the keys act on (INV-12); one that is out of the window is scrolled in. */
const focusGrid = <TRow>(api: GridApi<TRow>, root: Element | null): void => {
  const { focusedCell: cell, rows } = api.getSnapshot();
  const { getCellElement, getRowElement } = geometryOf<TRow, HTMLElement>(api);
  // A bar outside `<BMesh.Root>` finds the grid by one of its rows.
  const inside = root ?? rows.map(({ rowId }) => getRowElement(rowId)).find((row) => row !== null);
  const grid = inside?.closest(".bmesh-root")?.querySelector<HTMLElement>("[data-bmesh-root]");
  if (!grid?.isConnected) return;
  const isAway = cell !== undefined && getCellElement(cell.rowId, cell.columnId) === null;
  if (isAway && api.focusCell(cell.rowId, cell.columnId).ok) return;
  const stop = grid.tabIndex === 0 ? grid : grid.querySelector<HTMLElement>('[tabindex="0"]');
  stop?.focus();
};

/**
 * A ref for a bar or a button that goes away with its own act: when it had the focus, the browser would
 * drop it to the page, so the grid gets it.
 */
export const useFocusToGrid = <TRow>(api: GridApi<TRow>) =>
  useCallback(
    (bar: HTMLElement | null): (() => void) | undefined => {
      if (bar === null) return undefined;
      const { ownerDocument: document } = bar;
      const root = bar.closest(".bmesh-root");
      return () => {
        if (!bar.contains(document.activeElement)) return;
        // Once React is done: it is still there when only the ref changed.
        queueMicrotask(() => {
          const { activeElement, body } = document;
          if (activeElement === null || activeElement === body) focusGrid(api, root);
        });
      };
    },
    [api],
  );
