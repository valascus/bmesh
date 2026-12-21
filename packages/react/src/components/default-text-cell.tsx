import { useCallback, useLayoutEffect, useRef } from "react";
import type { HTMLAttributes } from "react";
import type { GridApi } from "@bmesh/core";
import type { CellFlash } from "../rendering/use-cell-format-composer";

/** Default flash duration; mirrors the `--bmesh-cell-flash-duration` theme token (Phase 13). */
export const FLASH_DURATION_MS = 600;

export type DefaultTextCellInteractions = Pick<
  HTMLAttributes<HTMLDivElement>,
  "onPointerDown" | "onPointerMove" | "onPointerUp" | "onPointerCancel"
>;

export interface DefaultTextCellProps<TRow> {
  api: GridApi<TRow>;
  rowId: string;
  columnId: string;
  columnType: string;
  crossField: boolean;
  ariaColIndex: number;
  ariaSelected: boolean;
  ariaCurrent: boolean;
  className: string;
  dataFocused: boolean;
  /** Optional: grid cells get pointer/context-menu handling delegated from their row. */
  interactions?: DefaultTextCellInteractions | undefined;
  composerRef?: (element: HTMLElement | null) => void;
  /** Direction-aware flash on the public box (Phase 13); delegates to the T0.4 composer. */
  flash?: CellFlash;
  /** Cancel a pending flash when this pooled node recycles to a new rowId (T0.4). */
  clearFlash?: () => void;
}

export const DefaultTextCell = <TRow,>({
  api,
  rowId,
  columnId,
  columnType,
  crossField,
  ariaColIndex,
  ariaSelected,
  ariaCurrent,
  className,
  dataFocused,
  interactions,
  composerRef,
  flash,
  clearFlash,
}: DefaultTextCellProps<TRow>) => {
  const ref = useRef<HTMLDivElement>(null);
  const textNodeRef = useRef<Text | null>(null);
  // Keep the latest flash callbacks without re-binding the value subscription on every render.
  const flashRef = useRef(flash);
  flashRef.current = flash;
  const clearFlashRef = useRef(clearFlash);
  clearFlashRef.current = clearFlash;

  // Stable merged ref so React does not detach/reattach (and the T0.4 composer is not recycled
  // and recreated) on every render — that churn would drop pending flash timers.
  const setRef = useCallback(
    (element: HTMLDivElement | null): void => {
      ref.current = element;
      composerRef?.(element);
    },
    [composerRef],
  );

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    let textNode = textNodeRef.current;
    if (!textNode || textNode.parentNode !== element) {
      textNode = document.createTextNode("");
      element.textContent = "";
      element.append(textNode);
      textNodeRef.current = textNode;
    }

    const update = () => {
      textNode.nodeValue = api.getFormattedCellValue(rowId, columnId);
      const change = api.getLastChange(rowId, columnId);
      if (change !== undefined) flashRef.current?.(change.direction, FLASH_DURATION_MS);
    };
    update();

    const unsubscribe = crossField
      ? api.subscribeRow(rowId, update)
      : api.subscribeCell(rowId, columnId, update);

    // Cancel any pending flash when this pooled node recycles to a new rowId or unmounts,
    // so an index-keyed node never shows the prior rowId's stale flash (T0.4 recycle-cancel).
    return () => {
      unsubscribe();
      clearFlashRef.current?.();
    };
  }, [api, rowId, columnId, crossField]);

  return (
    <div
      ref={setRef}
      role="gridcell"
      aria-colindex={ariaColIndex}
      aria-selected={ariaSelected ? true : undefined}
      aria-current={ariaCurrent ? "true" : undefined}
      tabIndex={ariaCurrent ? -1 : undefined}
      className={className}
      data-bmesh-column-id={columnId}
      data-bmesh-column-type={columnType}
      data-bmesh-focused={dataFocused ? "true" : undefined}
      {...interactions}
    />
  );
};
