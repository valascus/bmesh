import { useEffect, useState } from "react";
import {
  currencyScale,
  formatDecimal,
  formatMoney,
  getSelectionSummary,
  parseDecimal,
  peekSelectionSummary,
  type AggregationClause,
  type GridApi,
  type SelectionSummary,
} from "@bmesh/core";
import type { Item, ItemStatus } from "./data";

/** The amounts by side and currency, and how many items there are of each status. */
const AGGREGATIONS = [
  { field: "amount", function: "sum", as: "amount", by: ["side", "currency"] },
  { field: "id", function: "count", as: "items", by: ["status"] },
] as const satisfies readonly AggregationClause<Item>[];

export interface PaneSelection {
  readonly summary: SelectionSummary | undefined;
  /** The figures are those of the selection before. */
  readonly stale: boolean;
  readonly failed: boolean;
}
const NONE: PaneSelection = { summary: undefined, stale: false, failed: false };

/**
 * The figures of a grid's selection, asked for when the selection or the data changed. The old ones stay
 * until the new ones are there.
 */
export const useSelectionSummary = (api: GridApi<Item>): PaneSelection => {
  const [shown, setShown] = useState<PaneSelection>(NONE);
  useEffect(() => {
    let abort: AbortController | undefined;
    /** The selection that is being read, or could not be. */
    let asked: unknown;
    const read = (): void => {
      const selection = api.getSelection();
      const { value, precision } = api.getSelectionCount();
      if (value === 0 && precision === "exact") {
        abort?.abort();
        asked = undefined;
        setShown(NONE);
        return;
      }
      const known = peekSelectionSummary(api, { aggregations: AGGREGATIONS });
      if (known && !known.stale) {
        setShown((last) =>
          last.summary === known.summary && !last.stale && !last.failed
            ? last
            : { summary: known.summary, stale: false, failed: false },
        );
        return;
      }
      if (asked === selection) return;
      const { kind } = api.getSnapshot().queryState;
      if (kind === "loading" || kind === "refreshing") {
        // The rows of a new query are on their way: one question when they are there, not two.
        setShown((last) => (last.stale ? last : { ...last, stale: true }));
        return;
      }
      asked = selection;
      abort?.abort();
      const own = new AbortController();
      abort = own;
      setShown((last) => ({ summary: last.summary, stale: true, failed: false }));
      void getSelectionSummary(api, { aggregations: AGGREGATIONS, signal: own.signal }).then(
        (result) => {
          if (own.signal.aborted) return;
          if (result.ok) {
            asked = undefined;
            setShown({ summary: result.value, stale: false, failed: false });
          } else if (result.error.kind !== "aborted") {
            setShown((last) => ({ summary: last.summary, stale: true, failed: true }));
          }
        },
      );
    };
    read();
    const off = api.subscribe(read);
    return () => {
      off();
      abort?.abort();
    };
  }, [api]);
  return shown;
};

export interface PageSelection {
  readonly count: number;
  readonly isExact: boolean;
  /** Ticked, and not in the current filter. Undefined when the server cannot say. */
  readonly hidden: number | undefined;
  readonly sides: readonly string[];
  /** Per currency: the first side minus the second one when both are there. */
  readonly variance: string;
  readonly statuses: ReadonlyMap<ItemStatus, number>;
  readonly stale: boolean;
  readonly failed: boolean;
}

/** The selections of the grids on screen as one. */
export const combine = (panes: readonly PaneSelection[]): PageSelection => {
  const amounts = new Map<string, Map<string, { minor: bigint; scale: number }>>();
  const statuses = new Map<ItemStatus, number>();
  let count = 0;
  let isExact = true;
  let hidden: number | undefined = 0;
  for (const { summary } of panes) {
    if (!summary) continue;
    count += summary.count;
    isExact &&= summary.precision === "exact";
    hidden =
      hidden === undefined || summary.hiddenCount === undefined
        ? undefined
        : hidden + summary.hiddenCount;
    // The entries of all clauses are one list, and do not say of which clause they are.
    for (const { dimension, dimensions, value } of summary.byDimension) {
      const [side, currency] = dimensions ?? [];
      if (typeof side === "string" && typeof currency === "string") {
        const amount = parseDecimal(value ?? "0", currencyScale(currency));
        if (!amount.ok) continue;
        const ofSide = amounts.get(side) ?? new Map();
        amounts.set(side, ofSide.set(currency, amount.value));
      } else {
        const status = (dimensions?.[0] ?? dimension) as ItemStatus;
        statuses.set(status, (statuses.get(status) ?? 0) + Number(value));
      }
    }
  }
  const sides = [...amounts.keys()].sort();
  const totals = new Map<string, { minor: bigint; scale: number }>();
  sides.forEach((side, i) => {
    for (const [currency, { minor, scale }] of amounts.get(side)!) {
      const signed = sides.length === 2 && i === 1 ? -minor : minor;
      totals.set(currency, { minor: (totals.get(currency)?.minor ?? 0n) + signed, scale });
    }
  });
  const variance = [...totals]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([currency, { minor, scale }]) => {
      const text = formatMoney(formatDecimal(minor, scale), { currency });
      return totals.size > 1 ? `${currency} ${text}` : text;
    })
    .join("   ");
  return {
    count,
    isExact,
    hidden,
    sides,
    variance,
    statuses,
    stale: panes.some(({ stale }) => stale),
    failed: panes.some(({ failed }) => failed),
  };
};
