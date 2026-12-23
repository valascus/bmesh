/**
 * Interaction policy (master plan §7.7, D-22). Framework-neutral: the shell reads the resolved
 * policy and decides what a click, a context menu or Escape does to the selection.
 */

export type RowClickPolicy = "open" | "replace" | "toggle" | "none";
export type ContextMenuSelectionPolicy = "preserve" | "select-if-unselected";
export type EscapePolicy = "clear-range" | "clear-range-then-selection" | "none";

export interface InteractionOptions<TRow> {
  /** "open": click opens the row (onOpenRow); checkbox/Space select. Default "replace". */
  readonly rowClick?: RowClickPolicy;
  /** Default "preserve": a context menu never changes the selection. */
  readonly contextMenuSelection?: ContextMenuSelectionPolicy;
  /** Default "clear-range". Escape always exits an editor/menu first. */
  readonly escape?: EscapePolicy;
  /** Default 1000. */
  readonly rangeLimit?: number;
  /** `false`: no click, key or checkbox changes this row. A select-all, a group or a range over it does. */
  readonly isRowSelectable?: (row: TRow) => boolean;
  /**
   * Rows that nobody can change now. `useCellEditing` opens no editor there, and a row action made with
   * `unlessRowLocked` is not available. Selection and bulk actions do not ask it.
   */
  readonly isRowLocked?: (row: TRow) => boolean;
  /** a11y labels; default "item without a reference" (catalog `grid.rowNameFallback`). */
  readonly rowName?: (row: TRow) => string;
  /** Targets that never trigger row click/open. */
  readonly interactiveSelector?: string;
}

/** §8.17.1: targets that never trigger a row click or open. */
export const DEFAULT_INTERACTIVE_SELECTOR =
  "button,input,a,label,select,textarea,[data-bmesh-interactive]";

export interface ResolvedInteractionOptions<TRow> {
  readonly rowClick: RowClickPolicy;
  readonly contextMenuSelection: ContextMenuSelectionPolicy;
  readonly escape: EscapePolicy;
  readonly rangeLimit: number;
  readonly isRowSelectable: ((row: TRow) => boolean) | undefined;
  readonly isRowLocked: ((row: TRow) => boolean) | undefined;
  readonly rowName: ((row: TRow) => string) | undefined;
  readonly interactiveSelector: string;
}

/** D-22 library defaults. */
export const DEFAULT_INTERACTION_OPTIONS: ResolvedInteractionOptions<never> =
  /* @__PURE__ */ Object.freeze({
    rowClick: "replace",
    contextMenuSelection: "preserve",
    escape: "clear-range",
    rangeLimit: 1000,
    isRowSelectable: undefined,
    isRowLocked: undefined,
    rowName: undefined,
    interactiveSelector: DEFAULT_INTERACTIVE_SELECTOR,
  }) as ResolvedInteractionOptions<never>;

/** Applies the D-22 defaults to a (possibly partial or absent) option object. Pure. */
export const resolveInteractionOptions = <TRow>(
  options: InteractionOptions<TRow> | undefined,
): ResolvedInteractionOptions<TRow> => {
  const defaults = DEFAULT_INTERACTION_OPTIONS as ResolvedInteractionOptions<TRow>;
  if (options === undefined) return defaults;
  const rangeLimit = options.rangeLimit;
  return {
    rowClick: options.rowClick ?? defaults.rowClick,
    contextMenuSelection: options.contextMenuSelection ?? defaults.contextMenuSelection,
    escape: options.escape ?? defaults.escape,
    rangeLimit:
      rangeLimit !== undefined && Number.isFinite(rangeLimit) && rangeLimit > 0
        ? Math.floor(rangeLimit)
        : defaults.rangeLimit,
    isRowSelectable: options.isRowSelectable,
    isRowLocked: options.isRowLocked,
    rowName: options.rowName,
    interactiveSelector: options.interactiveSelector ?? defaults.interactiveSelector,
  };
};
