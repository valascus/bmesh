/**
 * The totals row (master plan §7.10, §8.6, R-PRO-22). A part of its own: `<BMesh.Footer>` only counts, so
 * a grid without totals does not bundle this file. The sums come from the `totals()` option.
 */
import { useCallback, useSyncExternalStore, type ReactElement, type ReactNode } from "react";
import {
  formatTotalsMessage,
  type AggregateValue,
  type GridApi,
  type GridSnapshot,
  type NormalizedColumn,
} from "@bmesh/core";
import { formatGridMessage, formatTotalIn } from "@bmesh/core/internal";
import { columnTypeOf, visibleColumnsOf } from "../columns/column-facts";
import { effectiveLayout } from "../columns/money-floor";
import { useGridApiContext } from "../hooks/use-grid-api-context";
import { useTestId } from "../hooks/use-grid-options";
import { shallowEqual, useSnapshotSelector } from "../hooks/use-grid-selector";
import { buildColumnPrefix, useScrollXPane } from "./horizontal-window";
import { BMeshParts, useAriaRows } from "./parts";
import { PinnedColumnPane } from "./pinned-column-pane";

export interface TotalsFooterProps {
  /**
   * The content of one cell. `lines`: the default text, one line per currency. Runs while the footer
   * renders, for each visible column that is summed.
   */
  readonly renderTotal?: (total: {
    readonly columnId: string;
    readonly value: AggregateValue;
    readonly lines: readonly string[];
  }) => ReactNode;
}

const TotalsRow = <TRow,>({ renderTotal }: TotalsFooterProps): ReactElement | null => {
  // It renders when its totals, columns or texts change, and hardly ever otherwise: nothing to keep.
  "use no memo";
  const api = useGridApiContext<TRow>() as GridApi<TRow>;
  const select = useCallback(
    (snapshot: GridSnapshot<TRow>) => ({
      totals: snapshot.totals,
      layout: effectiveLayout(api, snapshot),
      // The list has gone past an estimate that was too low.
      seen: snapshot.totalCount,
      isEmpty: snapshot.rows.length === 0 || snapshot.queryState.kind === "error",
    }),
    [api],
  );
  const view = useSnapshotSelector(api, select, shallowEqual);
  const scrollXPane = useScrollXPane();
  const ariaRows = useAriaRows(api);
  const testId = useTestId(api, "footer");
  const { totals, layout } = view;
  // Another locale or other messages reach what is on screen by the row channel only (ADR-0012).
  const hearRows = useCallback((listener: () => void) => api.subscribeRow("", listener), [api]);
  const messages = useSyncExternalStore(hearRows, () => api.getSnapshot().messages);
  const locale = useSyncExternalStore(hearRows, () => api.getSnapshot().locale) ?? "en-US";
  if (view.isEmpty) return null;

  const columns = visibleColumnsOf(layout);
  const isSummed = ({ id }: NormalizedColumn<TRow>): boolean =>
    totals!.columns.includes(id) && totals!.values[id] !== undefined;
  const first = totals ? columns.findIndex(isSummed) : -1;
  const isFailed =
    totals?.status === "error" && columns.some(({ id }) => totals.columns.includes(id));
  if (!isFailed && first < 0) return <BMeshParts.Footer<TRow> />;

  const row = {
    role: "row",
    "aria-rowindex": ariaRows < 0 ? undefined : ariaRows + 1,
    className: "bmesh-footer bmesh-totals",
    "data-bmesh-part": "footer",
    "data-testid": testId,
  } as const;
  if (isFailed) {
    // A one-cell row in the roving order, as the error rows of the body are (§8.20): ArrowDown from the
    // header goes to it, and Enter tries again.
    return (
      <div {...row} data-bmesh-state="totals-error">
        <div
          role="gridcell"
          className="bmesh-footer-cell"
          aria-colspan={columns.length}
          data-bmesh-state-cell=""
          tabIndex={-1}
        >
          <span role="alert">{formatTotalsMessage(messages, "totals.failed", locale)}</span>{" "}
          <button
            type="button"
            className="bmesh-state-action"
            tabIndex={-1}
            onClick={() => void api.retry()}
          >
            {formatGridMessage(messages, "bmesh.state.retry", locale)}
          </button>
        </div>
      </div>
    );
  }

  const { count, countPrecision, status, values } = totals!;
  const isLoading = status === "loading";
  const isExact = countPrecision === "exact";
  // No estimate is less than the rows that are here.
  const items =
    isExact || isLoading || count === undefined ? count : Math.max(count, view.seen ?? 0);
  const label = formatTotalsMessage(
    messages,
    items === undefined
      ? "totals.labelUncounted"
      : isExact
        ? "totals.label"
        : "totals.labelApproximate",
    locale,
    { count: items?.toLocaleString(locale) ?? "" },
    items,
  );
  const cell = (column: NormalizedColumn<TRow>, marginInlineStart: number): ReactNode => {
    const { id } = column;
    if (!isSummed(column)) return null;
    const value = values[id]!;
    return (
      <div
        key={id}
        role="gridcell"
        aria-colindex={columns.indexOf(column) + 1}
        className="bmesh-cell bmesh-total"
        data-bmesh-total={id}
        data-bmesh-column-type={columnTypeOf(column)}
        style={{ marginInlineStart, inlineSize: layout.widths[id] }}
      >
        {renderTotal?.({ columnId: id, value, lines: formatTotalIn(messages, value, locale) }) ??
          formatTotalIn(messages, value, locale, false, column).map((line) => (
            <div key={line}>{line}</div>
          ))}
        {Array.isArray(value) && value.some(({ unknown }) => unknown) ? (
          <span className="bmesh-status">
            {formatTotalsMessage(messages, "totals.unknownWhy", locale)}
          </span>
        ) : null}
      </div>
    );
  };
  const prefixOf = (of: readonly NormalizedColumn<TRow>[]) =>
    buildColumnPrefix(
      of.map(({ id }) => id),
      layout.widths,
    );
  /** Cells at their place in a pane as wide as its columns. */
  const strip = (of: readonly NormalizedColumn<TRow>[], className: string): ReactNode => {
    const { offsets, totalWidth } = prefixOf(of);
    return (
      <div className={className} style={{ inlineSize: totalWidth }}>
        {of.map((column) => cell(column, offsets[column.id]!))}
      </div>
    );
  };
  const pinned = (side: "start" | "end", of: readonly NormalizedColumn<TRow>[]): ReactNode => (
    <PinnedColumnPane side={side}>
      {of.length > 0 && strip(of, "bmesh-totals-strip")}
    </PinnedColumnPane>
  );
  // The label may be as wide as the columns before the first sum; it covers what scrolls under it.
  const { visibleStart, visibleMain, visibleEnd } = layout;
  const space =
    first < visibleStart.length + visibleMain.length
      ? prefixOf(columns.slice(0, first)).totalWidth
      : undefined;
  return (
    <div
      {...row}
      ref={scrollXPane}
      aria-label={first === 0 ? label : undefined}
      aria-busy={isLoading || undefined}
      data-bmesh-stale={isLoading ? "" : undefined}
    >
      {first === 0 ? null : (
        <div
          role="gridcell"
          aria-colindex={1}
          aria-colspan={first}
          className="bmesh-cell bmesh-totals-label"
          style={{ maxInlineSize: space }}
        >
          <span>{label}</span>
        </div>
      )}
      <div className="bmesh-totals-panes">
        {pinned("start", visibleStart)}
        <div className="bmesh-row-main">
          {strip(visibleMain, "bmesh-totals-strip bmesh-row-strip")}
        </div>
        {pinned("end", visibleEnd)}
      </div>
    </div>
  );
};

/**
 * The last row of the grid: "Total, 1,204 items" and, under each summed column, one line per currency.
 * It follows the columns and the horizontal scroll. While the sums of a new query load, the old ones are
 * dimmed. It shows `<BMesh.Footer>` when there are no totals (none are asked for, the adapter has none, or
 * their columns are hidden), and a retry when they could not be loaded.
 *
 * Put it where `<BMesh.Footer>` goes: in `<BMesh.Grid>`, or `<BMesh footer={<TotalsFooter />} />`.
 */
export const TotalsFooter = /* @__PURE__ */ Object.assign(TotalsRow, {
  displayName: "TotalsFooter",
  isFooter: true as const,
});
