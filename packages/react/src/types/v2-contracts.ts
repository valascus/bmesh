/**
 * Phase v2-02 contracts (master plan §7.6, §7.7, §7.8). TYPES ONLY, no runtime.
 *
 * Internal: NOT exported from the package index. Streams (a)–(d) code against these names and
 * export them (with docs, T-DOC-01) when their runtime lands. Types that a later phase owns
 * (live, totals, view state, test ids) are declared here as minimal placeholders, each marked
 * with the phase that replaces it.
 */
import type {
  AdapterResult,
  BlockCachePolicy,
  DroppedRef,
  Observable,
  RequestScheduler,
  SelectionPolicy,
  ViewFacet,
  ViewState,
} from "@bmesh/core";
import type { UseGridApiOptions as CurrentUseGridApiOptions } from "../hooks/use-grid-api";
import type { ReactColumnOverlay } from "./react-column-overlay";

// ─── Placeholders owned by later phases ───────────────────────────────────────

/** §7.12 view state as persisted by the app. Placeholder until P8: today's `ViewState`. */
export type PersistedViewState = ViewState;
/** §7.14 live options. Placeholder until P8. */
export interface LiveOptions {
  readonly mode?: "auto" | "manual" | "off";
}
/** §7.14 live state. Placeholder until P8; the snapshot source reports `{ mode: "auto", pending: 0 }`. */
export interface LiveState {
  readonly mode: "auto" | "manual" | "off";
  readonly pending: number;
}
/** §7.10 totals spec. Placeholder until P7. */
export interface TotalsSpec {
  readonly columns: readonly string[];
}
/** §7.10 totals state. Placeholder until P7; the snapshot source reports `undefined`. */
export interface TotalsState {
  readonly status: "idle" | "loading" | "success" | "error";
}
/** Announcement categories for the `announcer` option (stream (c) finalises the list). */
export type AnnouncementKind =
  | "loading"
  | "loaded"
  | "sort"
  | "selection"
  | "range"
  | "copy"
  | "action"
  | "error";
/**
 * Named parts for `getTestId` (T-CP-08, R-APP-38). With `getTestId: (part) => \`${grid}-${part}\``
 * the select-all checkbox is `${grid}-select-all` and a row checkbox is
 * `${grid}-row-${absoluteRowIndex}-checkbox`.
 */
export type GridPart =
  | "root"
  | "grid"
  | "header"
  | "header-cell"
  | "body"
  | "row"
  | "cell"
  | "footer"
  | "overlay"
  | "status"
  | "select-all"
  | `row-${number}-checkbox`;

/**
 * Mirrors `packages/core/src/editing/edit-seams.ts` (core does not export it yet). Stream (c)
 * replaces these two aliases with imports from `@bmesh/core` when it exports the seams.
 */
export type EditTrigger = "enter" | "f2" | "dblclick" | "double-tap" | "type" | "delete" | "api";
export type EditRejectReason =
  | "no-controller"
  | "column-not-editable"
  | "row-locked"
  | "not-a-data-row"
  | "controller-declined";

// ─── §7.8 Density and look (used by §7.6 and §7.7) ────────────────────────────

export type Density = {
  readonly rowHeight: number;
  readonly headerHeight?: number;
  readonly groupRowHeight?: number;
};
export interface LookOptions {
  readonly banded: boolean;
  readonly lines: "horizontal" | "all" | "none";
}
export interface DensityApi {
  setDensity(d: Density): AdapterResult<void>;
  setLook(l: Partial<LookOptions>): AdapterResult<void>;
}

// ─── §7.7 Interaction options and events ──────────────────────────────────────

export interface InteractionOptions<TRow> {
  /** "open": click opens the row (onOpenRow); checkbox/Space select. Default "replace". */
  readonly rowClick?: "open" | "replace" | "toggle" | "none";
  /** Default "preserve": a context menu never changes the selection. */
  readonly contextMenuSelection?: "preserve" | "select-if-unselected";
  /** Default "clear-range". Escape always exits an editor/menu first. */
  readonly escape?: "clear-range" | "clear-range-then-selection" | "none";
  readonly selectionColumn?: {
    readonly enabled: boolean;
    readonly header: "checkbox" | "none";
    readonly width?: number;
    readonly pin?: "start" | "end";
  };
  readonly rangeLimit?: number; // default 1000
  readonly isRowSelectable?: (row: TRow) => boolean;
  readonly isRowLocked?: (row: TRow) => boolean; // shared by editing, row actions, bulk gates
  readonly rowName?: (row: TRow) => string; // a11y labels; default "item without a reference"
  /** Selector for targets that never trigger row click/open. Default: "button,input,a,label,select,textarea,[data-bmesh-interactive]". */
  readonly interactiveSelector?: string;
}

/** Events added to api.events. `TRow` is kept from §7.7 for future row-typed payloads. */
// oxlint-disable-next-line no-unused-vars
export interface InteractionEvents<TRow> {
  readonly openRow: Observable<{
    readonly rowId: string;
    readonly source: "click" | "enter" | "menu" | "api";
  }>;
  readonly rowDoubleClick: Observable<{ readonly rowId: string; readonly columnId: string }>;
  readonly cellActivate: Observable<{
    readonly rowId: string;
    readonly columnId: string;
    readonly trigger: EditTrigger;
  }>;
  readonly editRejected: Observable<{
    readonly rowId: string;
    readonly columnId: string;
    readonly reason: EditRejectReason;
    readonly trigger: EditTrigger;
  }>;
  /**
   * Fires for a `delete` patch. For the open row it also fires when a revalidation (`refresh`,
   * `applyPending`, `query-changed`) settles and the id is in no block that revalidation fetched: the
   * grid then issues one request `aux: "resolve-row"` (`id-in([id]) ∧ effective filter ∧ search`,
   * limit 1). Empty → `rowRemoved`. Found → the open row object is refreshed and the panel stays.
   * An adapter without `id-in`: after `query-changed` → `rowRemoved`; after `refresh`/`applyPending`
   * → the panel stays on the last known row.
   */
  readonly rowRemoved: Observable<{ readonly rowIds: readonly string[] }>;
  readonly columnsChange: Observable<{
    readonly columnIds: readonly string[];
    readonly kind: "order" | "width" | "hidden" | "pinned";
    readonly origin: "user" | "api" | "link";
  }>;
  readonly viewApplied: Observable<{
    readonly dropped: readonly DroppedRef[];
    readonly ignored: readonly ViewFacet[];
  }>;
  readonly selectionNarrowed: Observable<{
    readonly dropped: readonly ("base" | "rules" | "range" | "ids")[];
    readonly ids?: readonly string[];
  }>;
  readonly selectionPruned: Observable<{ readonly ids: readonly string[] }>;
}
export interface OpenRowApi<TRow> {
  setOpenRow(rowId: string | undefined): void;
  getOpenRow(): string | undefined;
  /** Captured at open, replaced by every fetch or patch carrying its id, never evicted (INV-8). */
  getOpenRowData(): TRow | undefined;
}

// ─── §7.6 useGridApi options (additive to today's options) ────────────────────

/**
 * The §7.6 option set, layered over today's `UseGridApiOptions` so nothing current breaks.
 * Option classes (RC-F-6):
 * - read once per `gridKey`: `initialViewState`, `requestScheduler`, `blockCache`, `deferUntilSized`;
 * - latest-ref: `getRowId`, `columns`, `announcer`, `getTestId`, `portalContainer`, `clock`, and the
 *   function members of `interaction`;
 * - controlled by value: `adapter`, `enabled`, `density`, `look`, `live.mode`, `totals`,
 *   `selectionPolicy`, and the scalar members of `interaction`.
 * While a controlled option is supplied the prop is the only writer (the setter returns
 * `validation` / `controlled-option`).
 */
export type UseGridApiOptions<TRow> = CurrentUseGridApiOptions<TRow> & {
  /** Applied in place by column id; identity changes never rebuild or fetch. */
  readonly columns?: readonly ReactColumnOverlay<TRow>[];
  /** Read once per gridKey. */
  readonly initialViewState?: PersistedViewState;
  readonly requestScheduler?: RequestScheduler; // distinct from CreateGridOptions.scheduler (frame/timer clock)
  readonly blockCache?: Partial<BlockCachePolicy>;
  readonly selectionPolicy?: Partial<SelectionPolicy>;
  readonly interaction?: InteractionOptions<TRow>;
  readonly density?: Density;
  readonly look?: Partial<LookOptions>;
  readonly live?: LiveOptions;
  readonly totals?: TotalsSpec;
  /** Latest-ref; default system clock and zone. Drives FormatContext.now() and the midnight timer (§8.18.3). */
  readonly clock?: { readonly now: () => number; readonly timeZone: string };
  /** undefined: internal live region. false: silent. function: the app announces. */
  readonly announcer?: false | ((message: string, kind: AnnouncementKind) => void);
  readonly getTestId?: (part: GridPart) => string | undefined;
  readonly portalContainer?: HTMLElement | null;
  /** Defer "initial" until the viewport has a non-zero size (default true). */
  readonly deferUntilSized?: boolean;
};

// ─── §7.8 Geometry ────────────────────────────────────────────────────────────

export interface GridRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}
export interface GridLayout {
  readonly header: GridRect; // Root-relative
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
export interface GridGeometryApi {
  getLayout(): GridLayout;
  /** Root-relative, scroll-adjusted; undefined when hidden or outside the column window. */
  getColumnRect(columnId: string): GridRect | undefined;
  /** Computed by the Virtualizer; never forces layout; undefined when not mounted. */
  getRowRect(rowId: string): GridRect | undefined;
  /** At most once per frame, after commit, only when a GridLayout value changed. */
  onLayout(listener: (layout: GridLayout) => void): () => void;
  /** Read-only escape hatches; may return null; never cache. */
  getRowElement(rowId: string): HTMLElement | null;
  getCellElement(rowId: string, columnId: string): HTMLElement | null;
  /** A non-resident id returns err({ kind: "not-found" }) and never fetches (no "index-of-id" reason; INV-1). */
  scrollToRow(
    rowId: string,
    opts?: { readonly align?: "start" | "center" | "end" | "nearest" },
  ): Promise<AdapterResult<void>>;
  setScrollLeft(px: number, opts?: { readonly origin?: "api" | "link" }): void;
  getScrollLeft(): number;
}
