/**
 * Geometry host (master plan §7.8, D-14, D-34). Framework-neutral: the shell (React) measures the
 * DOM and attaches a {@link GeometryProvider}; the host derives column and row rects from the grid
 * state (column layout, row metrics, viewport) so a rect query never forces layout.
 *
 * The host is attached to an api from the outside (`geometryOf(api)`, WeakMap-cached), so the
 * composition root (`create-grid.ts`) needs no wiring. Element accessors are read-only escape
 * hatches: they may return `null` and callers must never cache them.
 */
import { err, gridError, ok, type AdapterResult } from "../adapter/errors";
import type { GridApi } from "../grid/grid-api";

export interface GridRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface GridLayout {
  /** Root-relative. */
  readonly header: GridRect;
  readonly body: GridRect;
  readonly footer: GridRect | undefined;
  /** Draft Band + keep-on-top band; undefined when both are empty. */
  readonly topBand: GridRect | undefined;
  readonly scrollbar: { readonly vertical: number; readonly horizontal: number };
  readonly pinnedStartWidth: number;
  readonly pinnedEndWidth: number;
  readonly rowHeight: number;
  readonly headerHeight: number;
}

/** DOM measurements supplied by the shell. All rects are Root-relative. */
export interface GeometryMeasurements {
  readonly header: GridRect;
  readonly body: GridRect;
  readonly footer: GridRect | undefined;
  readonly topBand: GridRect | undefined;
  readonly scrollbar: { readonly vertical: number; readonly horizontal: number };
}

/** What the shell attaches. `TElement` is the shell's element type (HTMLElement in the DOM). */
export interface GeometryProvider<TElement = unknown> {
  measure(): GeometryMeasurements;
  rowElement(rowId: string): TElement | null;
  cellElement(rowId: string, columnId: string): TElement | null;
  setScrollLeft(px: number, origin: "api" | "link"): void;
  scrollLeft(): number;
}

export interface GridGeometryApi<TElement = unknown> {
  getLayout(): GridLayout;
  /** Root-relative, scroll-adjusted; undefined when hidden or outside the column window. */
  getColumnRect(columnId: string): GridRect | undefined;
  /** From the row metrics; never forces layout; undefined when not mounted. */
  getRowRect(rowId: string): GridRect | undefined;
  /** Emits after `notifyLayout()` only when a `GridLayout` value changed. */
  onLayout(listener: (layout: GridLayout) => void): () => void;
  /** Read-only escape hatches; may return null; never cache. */
  getRowElement(rowId: string): TElement | null;
  getCellElement(rowId: string, columnId: string): TElement | null;
  /** A non-resident id returns err({ kind: "not-found" }) and never fetches (INV-1). */
  scrollToRow(
    rowId: string,
    opts?: { readonly align?: "start" | "center" | "end" | "nearest" },
  ): Promise<AdapterResult<void>>;
  setScrollLeft(px: number, opts?: { readonly origin?: "api" | "link" }): void;
  getScrollLeft(): number;
}

/** Internal surface used by the shell. */
export interface GeometryHost<TElement = unknown> extends GridGeometryApi<TElement> {
  /** Attaches the shell's provider; returns the detach. A second attach replaces the first. */
  attach(provider: GeometryProvider<TElement>): () => void;
  /** Called by the shell after a commit, a resize or a scroll (coalesced to one per frame). */
  notifyLayout(): void;
  /** The last computed layout without measuring (for render-time reads); measures once if none. */
  peekLayout(): GridLayout;
  /** Number of `onLayout` listeners (the shell skips per-frame measuring when 0). */
  listenerCount(): number;
}

const ZERO_RECT: GridRect = /* @__PURE__ */ Object.freeze({ x: 0, y: 0, width: 0, height: 0 });

const EMPTY_MEASUREMENTS: GeometryMeasurements = /* @__PURE__ */ Object.freeze({
  header: ZERO_RECT,
  body: ZERO_RECT,
  footer: undefined,
  topBand: undefined,
  scrollbar: /* @__PURE__ */ Object.freeze({ vertical: 0, horizontal: 0 }),
});

const sameRect = (a: GridRect | undefined, b: GridRect | undefined): boolean =>
  a === b ||
  (a !== undefined &&
    b !== undefined &&
    a.x === b.x &&
    a.y === b.y &&
    a.width === b.width &&
    a.height === b.height);

export const sameLayout = (a: GridLayout, b: GridLayout): boolean =>
  sameRect(a.header, b.header) &&
  sameRect(a.body, b.body) &&
  sameRect(a.footer, b.footer) &&
  sameRect(a.topBand, b.topBand) &&
  a.scrollbar.vertical === b.scrollbar.vertical &&
  a.scrollbar.horizontal === b.scrollbar.horizontal &&
  a.pinnedStartWidth === b.pinnedStartWidth &&
  a.pinnedEndWidth === b.pinnedEndWidth &&
  a.rowHeight === b.rowHeight &&
  a.headerHeight === b.headerHeight;

const sumWidths = (ids: readonly { id: string }[], widths: Readonly<Record<string, number>>) =>
  ids.reduce((total, column) => total + (widths[column.id] ?? 0), 0);

export const createGeometryHost = <TRow, TElement = unknown>(
  api: GridApi<TRow>,
): GeometryHost<TElement> => {
  let provider: GeometryProvider<TElement> | undefined;
  const listeners = new Set<(layout: GridLayout) => void>();
  let last: GridLayout | undefined;
  let lastEmitted: GridLayout | undefined;

  const computeLayout = (): GridLayout => {
    const m = provider?.measure() ?? EMPTY_MEASUREMENTS;
    const snapshot = api.getSnapshot();
    const { columnLayout, viewport } = snapshot;
    return {
      header: m.header,
      body: m.body,
      footer: m.footer,
      topBand: m.topBand,
      scrollbar: m.scrollbar,
      pinnedStartWidth: sumWidths(columnLayout.visibleStart, columnLayout.widths),
      pinnedEndWidth: sumWidths(columnLayout.visibleEnd, columnLayout.widths),
      rowHeight: viewport.rowHeight,
      headerHeight: m.header.height,
    };
  };

  const getLayout = (): GridLayout => {
    const next = computeLayout();
    // Keep identity while the values are equal (stable for useSyncExternalStore selectors).
    if (last !== undefined && sameLayout(last, next)) return last;
    last = next;
    return next;
  };

  const scrollLeft = (): number => provider?.scrollLeft() ?? api.getSnapshot().viewport.scrollLeft;

  const getColumnRect = (columnId: string): GridRect | undefined => {
    const layout = getLayout();
    const { columnLayout } = api.getSnapshot();
    const { widths } = columnLayout;
    const top = layout.header.y;
    const height = layout.header.height + layout.body.height;
    const left = layout.body.x;
    const find = (columns: readonly { id: string }[]): number | undefined => {
      let x = 0;
      for (const column of columns) {
        if (column.id === columnId) return x;
        x += widths[column.id] ?? 0;
      }
      return undefined;
    };
    const width = widths[columnId] ?? 0;
    const start = find(columnLayout.visibleStart);
    if (start !== undefined) return { x: left + start, y: top, width, height };
    const end = find(columnLayout.visibleEnd);
    if (end !== undefined) {
      const endStart = layout.body.width - layout.scrollbar.vertical - layout.pinnedEndWidth;
      return { x: left + endStart + end, y: top, width, height };
    }
    const main = find(columnLayout.visibleMain);
    if (main === undefined) return undefined; // hidden or unknown
    const x = layout.pinnedStartWidth + main - scrollLeft();
    const mainEnd = layout.body.width - layout.scrollbar.vertical - layout.pinnedEndWidth;
    // Outside the visible main window (the body has a size and the column is clipped away).
    if (layout.body.width > 0 && (x + width <= layout.pinnedStartWidth || x >= mainEnd)) {
      return undefined;
    }
    return { x: left + x, y: top, width, height };
  };

  const getRowRect = (rowId: string): GridRect | undefined => {
    const snapshot = api.getSnapshot();
    const local = snapshot.rows.findIndex((row) => row.rowId === rowId);
    if (local < 0) return undefined;
    const index = snapshot.rowsStartIndex + local;
    const metrics = snapshot.renderRowMetrics;
    const rowHeight = snapshot.viewport.rowHeight;
    const offset = metrics?.offsets[index] ?? index * rowHeight;
    const height = metrics?.heights[index] ?? rowHeight;
    const layout = getLayout();
    return {
      x: layout.body.x,
      y: layout.body.y + offset - snapshot.viewport.scrollTop,
      width: layout.body.width - layout.scrollbar.vertical,
      height,
    };
  };

  return {
    attach(next) {
      provider = next;
      return () => {
        if (provider === next) provider = undefined;
      };
    },
    notifyLayout() {
      const layout = getLayout();
      if (layout === lastEmitted) return;
      lastEmitted = layout;
      for (const listener of listeners) listener(layout);
    },
    getLayout,
    peekLayout: () => last ?? getLayout(),
    listenerCount: () => listeners.size,
    getColumnRect,
    getRowRect,
    onLayout(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getRowElement: (rowId) => provider?.rowElement(rowId) ?? null,
    getCellElement: (rowId, columnId) => provider?.cellElement(rowId, columnId) ?? null,
    scrollToRow(rowId, opts) {
      if (api.getRenderRow(rowId) === undefined) {
        return Promise.resolve(
          err(gridError("not-found", `Row "${rowId}" is not resident; nothing was fetched.`)),
        );
      }
      const align = opts?.align === "nearest" ? "auto" : opts?.align;
      const result = api.scrollToRow(rowId, align === undefined ? undefined : { align });
      return Promise.resolve(result.ok ? ok(undefined) : result);
    },
    setScrollLeft(px, opts) {
      const origin = opts?.origin ?? "api";
      // A linked offset is another scroller's own value: negative in RTL, clamped by the browser.
      provider?.setScrollLeft(origin === "link" ? px : Math.max(0, px), origin);
    },
    getScrollLeft: scrollLeft,
  };
};

const hosts = /* @__PURE__ */ new WeakMap<object, GeometryHost<unknown>>();

/** The geometry host of an api (created on first use; collected with the api). */
export const geometryOf = <TRow, TElement = unknown>(
  api: GridApi<TRow>,
): GeometryHost<TElement> => {
  let host = hosts.get(api) as GeometryHost<TElement> | undefined;
  if (host === undefined) {
    host = createGeometryHost<TRow, TElement>(api);
    hosts.set(api, host as GeometryHost<unknown>);
  }
  return host;
};
