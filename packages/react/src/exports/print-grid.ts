import type { GridApi } from "@hbfs-grid/core";

export interface PrintGridOptions {
  /** The element carrying the `hbfs-grid` class to flag for print. Defaults to the closest .hbfs-grid. */
  root?: HTMLElement | null;
  /** Class toggled on the root during print. */
  printClassName?: string;
}

const DEFAULT_PRINT_CLASS = "hbfs-grid-print-mode";

const resolveRoot = (root: HTMLElement | null | undefined): HTMLElement | undefined => {
  if (root) return root;
  if (typeof document === "undefined") return undefined;
  const found = document.querySelector<HTMLElement>(".hbfs-grid");
  return found ?? undefined;
};

/**
 * Devirtualize → print → restore. Restoration is made idempotent with a guard so the
 * try/finally path and the one-shot `afterprint` listener cannot restore twice. Returns
 * a manual restore() (also idempotent) for callers that want to restore explicitly.
 */
export const printGrid = <TRow>(api: GridApi<TRow>, opts: PrintGridOptions = {}): (() => void) => {
  const printClassName = opts.printClassName ?? DEFAULT_PRINT_CLASS;
  const root = resolveRoot(opts.root);
  const snapshot = api.getSnapshot();
  const { viewport } = snapshot;
  const previousFocus = snapshot.focusedCell;

  // Full extent so the virtual row pool mounts every loaded/known row for printing.
  const fullExtent =
    snapshot.scrollHeight ??
    (snapshot.totalCount !== undefined
      ? snapshot.totalCount * viewport.rowHeight
      : viewport.containerHeight);

  let restored = false;
  const restore = (): void => {
    if (restored) return;
    restored = true;
    if (typeof window !== "undefined") {
      window.removeEventListener("afterprint", restore);
    }
    root?.classList.remove(printClassName);
    api.setViewport({
      scrollTop: viewport.scrollTop,
      scrollLeft: viewport.scrollLeft,
      containerHeight: viewport.containerHeight,
      containerWidth: viewport.containerWidth,
    });
    if (previousFocus) {
      api.focusCell(previousFocus.rowId, previousFocus.columnId);
    }
  };

  root?.classList.add(printClassName);
  api.setViewport({ scrollTop: 0, containerHeight: Math.ceil(fullExtent) });

  // On a real browser `afterprint` fires after the dialog closes; the one-shot listener
  // performs the restore then. The `restored` guard neutralizes any double-fire with the
  // explicit restore() the caller may invoke.
  const canDeferToAfterPrint = typeof window !== "undefined";
  if (canDeferToAfterPrint) {
    window.addEventListener("afterprint", restore, { once: true });
  }

  // try/finally guarantees restoration even when print throws or is unavailable. On the
  // success path we defer to `afterprint` (or the caller's restore()) so the print-mode
  // class stays applied while the dialog is open; the finally only restores eagerly when
  // print could not run or threw, so a cancel/throw never leaves the grid devirtualized.
  let printed = false;
  try {
    if (canDeferToAfterPrint && typeof window.print === "function") {
      window.print();
      printed = true;
    }
  } finally {
    if (!printed) restore();
  }

  return restore;
};
