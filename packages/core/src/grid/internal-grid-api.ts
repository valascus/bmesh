/**
 * What the packages of bmesh use of a grid beside its public api. An app never gets this type: `createGrid`
 * returns a `GridApi`, and the object is the same one. It may change in any release.
 */
import type { AdapterResult } from "../adapter/errors";
import type { AggregateValue } from "../aggregates/aggregates";
import type { Field } from "../columns/column-def";
import type { CopyCellsOptions, CopyCellsResult } from "../export/copy-model";
import type { InternalChildRowsApi } from "../rows/child-rows-model";
import type { InternalKeepOnTopApi } from "../rows/keep-on-top-model";
import type { ContextMenuAnchor, GridWarningEvent, KeyModifiers } from "./events";
import type { CreateGridOptions, GridApi } from "./grid-api";
import type { DraftsState } from "./grid-snapshot";
import type { RenderRow } from "./render-row";

export interface InternalGridApi<TRow>
  extends GridApi<TRow>, InternalChildRowsApi, Partial<InternalKeepOnTopApi> {
  copyCells: {
    (options?: CopyCellsOptions): Promise<CopyCellsResult>;
    /** No copier: Ctrl/Cmd+C copies the text on screen. */
    readonly _isOff?: true;
  };
  selectAllMatching: {
    (): AdapterResult<void>;
    /** No `selection`: nothing can be selected, so a shell keeps no room for it. */
    readonly _isOff?: true;
  };
  /**
   * Of the `copier` option. Asked in each frame of a drag of a cell range, with the pointer event
   * that began it and the last one: scrolls when the pointer is near an edge.
   */
  _dragAt?(
    began: unknown,
    last: unknown,
  ): /** The element there; `isScrolling`: ask again in the next frame. */
    { readonly target: unknown; readonly isScrolling?: true } | undefined;
  /** The user began or ended a drag of the cell range: meanwhile no change of the rows ends it. */
  _dragRange?(isDragged: boolean): void;

  _notifyRowClick(rowId: string, modifiers: KeyModifiers): void;
  _notifyRowFocus(rowId: string, source: "keyboard" | "mouse" | "api"): void;
  _notifyContextMenu(
    event:
      | { target: "cell"; rowId: string; columnId: string; anchor: ContextMenuAnchor }
      | { target: "row"; rowId: string; anchor: ContextMenuAnchor }
      | { target: "group"; rowId: string; anchor: ContextMenuAnchor }
      | { target: "header"; columnId: string; anchor: ContextMenuAnchor },
  ): boolean;
  /**
   * Items are being created above the rows: they count in `aria-rowindex`, and these columns show
   * although the view hides them (no `columnsChange`, not in the view state). The rows stay as they are.
   * The same object again: the rows are projected now, and not in the next frame, for the room that
   * `setViewport` told. Only for a window whose rows are here: one that loads would show without them.
   */
  _setDrafts(drafts: DraftsState | undefined): void;
  /** Display rows of the grouped index space; -1 while any size is unknown (INV-18). */
  _groupedRowCount(): number;
  /** The display index space of the current view: groups, rows, detail rows, unloaded slots. */
  _displayRows(): DisplayRows<TRow>;
  /** The id of the group a loaded group or row sits in. */
  _parentGroupId(rowId: string): string | undefined;
  /** What `FormatContext.now()` returns. */ _now(): number;
  /**
   * Takes over the pinned rows, the row formats and the column groups of new options. No read. It publishes, and
   * what `setLocale` and `setMessages` wrote is heard with it; with `isQuiet` only the rows hear of it.
   */
  _setShown(
    next: Pick<
      CreateGridOptions<TRow>,
      "columnGroups" | "pinnedTop" | "pinnedBottom" | "rowClassName" | "rowClassRules" | "rowStyle"
    >,
    isQuiet: boolean,
  ): void;
  /** What a sort by this column names; undefined when the adapter cannot sort by it. */
  _sortField(columnId: string): Field<TRow> | undefined;
  /** With the `totals` option: the subtotal of a column it sums, as text. */
  _totalText?(columnId: string, value: AggregateValue): string | undefined;
  _emitWarning(event: GridWarningEvent): void;
  _ackScrollRequest(id: number): void;
  _ackFocusRequest(id: number): void;
}

/** See `InternalGridApi._displayRows`. Indices are absolute, not relative to the mounted window. */
export interface DisplayRows<TRow> {
  size(): number;
  /** Undefined for a row that is not loaded, or inside a collapsed group. */
  indexOf(rowId: string): number | undefined;
  /** Undefined past the end, and for a flat row that is not loaded. */
  rowAt(displayIndex: number): RenderRow<TRow> | undefined;
}

/** The same object: each grid of `createGrid` has these members, its type only does not say so. */
export const internalOf = <TRow>(api: GridApi<TRow>): InternalGridApi<TRow> =>
  api as InternalGridApi<TRow>;
