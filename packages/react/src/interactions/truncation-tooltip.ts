/**
 * Truncation tooltip (master plan R-PRO-02, T-CP-09, T-A11Y-05, WCAG 1.4.13): ONE delegated
 * tooltip per Grid element.
 *
 * - `pointerover` and `focusin` on a data cell arm a 500 ms rest timer; the tooltip opens only
 *   when the cell is truncated (`scrollWidth > clientWidth`, measured when the timer fires) and
 *   has text (`api.getFormattedCellValue`).
 * - The tooltip is `aria-hidden` (the cell text is already complete in the DOM) and stays open
 *   while the pointer is over it (hoverable).
 * - Escape closes it WITHOUT clearing the range or moving focus: the Escape is consumed only while
 *   the tooltip is open (dismissible).
 * - Every timer is cleared on dispose (INV-13); the tooltip element is removed.
 *
 * It attaches its own listeners to the Grid element, so it never edits the delegated-events module.
 */
import { useEffect, type RefObject } from "react";
import type { GridApi, NormalizedColumn } from "@bmesh/core";
import { gridOptionsOf } from "../hooks/grid-options";

export const TOOLTIP_REST_MS = 500;
/** Time the pointer has to travel from the cell to the tooltip before it closes. */
export const TOOLTIP_GRACE_MS = 150;

export interface TruncationTooltipOptions {
  readonly delayMs?: number;
  readonly graceMs?: number;
}

/** Columns flagged `truncate` ellipsise; the cell carries `data-bmesh-truncate` (themes style it). */
export const isTruncateColumn = <TRow>(column: NormalizedColumn<TRow>): boolean =>
  column.kind === "schema" && column.column.truncate === true;

const CELL = "[data-bmesh-column-id]";
const ROW = "[data-bmesh-row-id]";

const cellOf = (target: EventTarget | null, grid: HTMLElement): HTMLElement | undefined => {
  if (!(target instanceof Element)) return undefined;
  const cell = target.closest<HTMLElement>(CELL);
  if (cell === null || !grid.contains(cell)) return undefined;
  return cell;
};

export const attachTruncationTooltip = <TRow>(
  api: GridApi<TRow>,
  grid: HTMLElement,
  options: TruncationTooltipOptions = {},
): (() => void) => {
  const delayMs = options.delayMs ?? TOOLTIP_REST_MS;
  const graceMs = options.graceMs ?? TOOLTIP_GRACE_MS;
  const doc = grid.ownerDocument;
  let restTimer: ReturnType<typeof setTimeout> | undefined;
  let graceTimer: ReturnType<typeof setTimeout> | undefined;
  let tooltip: HTMLElement | undefined;
  let armedCell: HTMLElement | undefined;
  let tooltipHovered = false;

  const clearRest = (): void => {
    if (restTimer !== undefined) clearTimeout(restTimer);
    restTimer = undefined;
  };
  const clearGrace = (): void => {
    if (graceTimer !== undefined) clearTimeout(graceTimer);
    graceTimer = undefined;
  };
  const close = (): void => {
    clearRest();
    clearGrace();
    tooltipHovered = false;
    armedCell = undefined;
    if (tooltip !== undefined) {
      tooltip.remove();
      tooltip = undefined;
    }
  };

  const textOf = (cell: HTMLElement): string => {
    const columnId = cell.getAttribute("data-bmesh-column-id");
    const rowId = cell.closest<HTMLElement>(ROW)?.getAttribute("data-bmesh-row-id");
    if (columnId === null || rowId === null || rowId === undefined) return "";
    return api.getFormattedCellValue(rowId, columnId);
  };

  const open = (cell: HTMLElement): void => {
    if (!cell.isConnected || cell.scrollWidth <= cell.clientWidth) return;
    const text = textOf(cell);
    if (text === "") return;
    // Inside Root by default, so the tooltip inherits the theme; `portalContainer` wins.
    const container =
      gridOptionsOf(api).get("portalContainer") ??
      grid.closest<HTMLElement>(".bmesh-root") ??
      doc.body;
    const element = doc.createElement("div");
    element.className = "bmesh-truncation-tooltip";
    element.setAttribute("aria-hidden", "true");
    element.setAttribute("data-bmesh-part", "truncation-tooltip");
    element.textContent = text;
    const rect = cell.getBoundingClientRect();
    element.style.position = "fixed";
    element.style.insetBlockStart = `${rect.bottom + 4}px`;
    element.style.insetInlineStart = `${Math.max(0, rect.left)}px`;
    element.addEventListener("pointerenter", () => {
      tooltipHovered = true;
      clearGrace();
    });
    element.addEventListener("pointerleave", () => {
      tooltipHovered = false;
      close();
    });
    container.appendChild(element);
    tooltip = element;
  };

  const arm = (cell: HTMLElement): void => {
    clearGrace();
    if (armedCell === cell && (restTimer !== undefined || tooltip !== undefined)) return;
    close();
    armedCell = cell;
    restTimer = setTimeout(() => {
      restTimer = undefined;
      open(cell);
    }, delayMs);
  };

  const onOver = (event: Event): void => {
    const cell = cellOf(event.target, grid);
    if (cell === undefined) return;
    arm(cell);
  };
  const onPointerOut = (event: Event): void => {
    const related = (event as PointerEvent).relatedTarget;
    if (related instanceof Node) {
      if (tooltip?.contains(related) === true) return;
      if (armedCell?.contains(related) === true) return;
    }
    if (tooltip === undefined) {
      close();
      return;
    }
    clearGrace();
    graceTimer = setTimeout(() => {
      graceTimer = undefined;
      if (!tooltipHovered) close();
    }, graceMs);
  };
  const onFocusOut = (): void => {
    if (!tooltipHovered) close();
  };
  const onKeyDown = (event: Event): void => {
    if ((event as KeyboardEvent).key !== "Escape" || tooltip === undefined) return;
    // Dismissible (WCAG 1.4.13): consume the Escape so it neither clears the range nor moves focus.
    event.stopImmediatePropagation();
    event.preventDefault();
    close();
  };
  const onDismiss = (): void => close();

  grid.addEventListener("pointerover", onOver);
  grid.addEventListener("focusin", onOver);
  grid.addEventListener("pointerout", onPointerOut);
  grid.addEventListener("focusout", onFocusOut);
  grid.addEventListener("keydown", onKeyDown, true);
  grid.addEventListener("pointerdown", onDismiss, true);
  grid.addEventListener("scroll", onDismiss, { capture: true, passive: true });
  return () => {
    grid.removeEventListener("pointerover", onOver);
    grid.removeEventListener("focusin", onOver);
    grid.removeEventListener("pointerout", onPointerOut);
    grid.removeEventListener("focusout", onFocusOut);
    grid.removeEventListener("keydown", onKeyDown, true);
    grid.removeEventListener("pointerdown", onDismiss, true);
    grid.removeEventListener("scroll", onDismiss, true);
    close();
  };
};

/** Mounts the delegated tooltip on the Grid element; timers are cleaned on unmount (INV-13). */
export const useTruncationTooltip = <TRow>(
  api: GridApi<TRow>,
  gridRef: RefObject<HTMLElement | null>,
): void => {
  useEffect(() => {
    const grid = gridRef.current;
    if (grid === null) return undefined;
    return attachTruncationTooltip(api, grid);
  }, [api, gridRef]);
};
