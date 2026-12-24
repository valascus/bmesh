import type { FinanceI18nOptions, FinanceMessageKey } from "./messages";
import { formatFinanceNumber, resolveFinanceMessage } from "./messages";

/** Lifecycle of the period-end figures: only `ready` carries counts. */
export type MatchPosition = "ready" | "preparing" | "failed" | "missing" | "noCheckpoint";

export interface MatchCounts {
  readonly auto: number;
  readonly manual: number;
  readonly tagged: number;
  /** Defaults to `max(0, total - auto - manual - tagged)`. */
  readonly untagged?: number;
  readonly total: number;
  /** Defaults to `"ready"`. Anything else yields a state caption and no figure. */
  readonly position?: MatchPosition;
}

export interface MatchCaptionOptions extends FinanceI18nOptions {
  /**
   * OD-7. `false` (default, the prototype): "tagged" items are not matched, so the figure is
   * `(auto + manual) / total`. `true` counts them as matched. The caption still lists the tagged count.
   */
  readonly countTaggedAsMatched?: boolean;
}

export type MatchCaptionKind = "figure" | "empty" | MatchPosition;

export interface MatchCaption {
  readonly kind: MatchCaptionKind;
  /** The cell's accessible name and visible words. */
  readonly caption: string;
  /** Floored whole percent used in the caption, or `null` when there is no figure. */
  readonly percent: number | null;
  /** The exact, un-floored matched share in percent (0 to 100), `null` when there is no figure. Sort and range-filter on this. */
  readonly sortValue: number | null;
  /** The caption: what a CSV / copy carries. */
  readonly exportValue: string;
  /** The caption: what quick search matches. */
  readonly searchText: string;
}

const STATE_KEY = {
  preparing: "finance.match.state.preparing",
  failed: "finance.match.state.failed",
  missing: "finance.match.state.missing",
  noCheckpoint: "finance.match.state.noCheckpoint",
} as const;

const count = (value: number): number => (Number.isFinite(value) && value > 0 ? value : 0);

const noFigure = (kind: MatchCaptionKind, caption: string): MatchCaption => ({
  kind,
  caption,
  percent: null,
  sortValue: null,
  exportValue: caption,
  searchText: caption,
});

/**
 * Caption words for the Items-in-period cell (§8.18.1), a pure function of the counts:
 * `"97% matched · 12 untagged · 40 tagged"`.
 *
 * - The percent is floored, computed in integers (`floor(matched * 100 / total)`), so 29 of 100 is
 *   29, not 28.999... floored to 28.
 * - `">99% matched"` when matched < total and the floored percent is 99 or more; `100%` only when
 *   matched = total.
 * - Untagged is listed before tagged; each suffix is omitted at 0; numbers are locale-formatted.
 */
export const matchCaption = (
  counts: MatchCounts,
  options: MatchCaptionOptions = {},
): MatchCaption => {
  const text = (key: FinanceMessageKey, params?: Readonly<Record<string, string>>, n?: number) =>
    resolveFinanceMessage(key, options, params, n);
  const locale = options.locale;
  const position = counts.position ?? "ready";
  if (position !== "ready") return noFigure(position, text(STATE_KEY[position]));

  const total = count(counts.total);
  if (total === 0) return noFigure("empty", text("finance.match.empty"));

  const auto = count(counts.auto);
  const manual = count(counts.manual);
  const tagged = count(counts.tagged);
  const untagged =
    counts.untagged === undefined
      ? Math.max(0, total - auto - manual - tagged)
      : count(counts.untagged);
  const matched = auto + manual + (options.countTaggedAsMatched === true ? tagged : 0);

  const percent = Math.floor((matched * 100) / total);
  const head =
    matched < total && percent >= 99
      ? text("finance.match.matchedAlmostAll")
      : text("finance.match.matched", { percent: formatFinanceNumber(percent, locale) });
  const words = [head];
  if (untagged > 0) {
    words.push(
      text("finance.match.untagged", { count: formatFinanceNumber(untagged, locale) }, untagged),
    );
  }
  if (tagged > 0) {
    words.push(
      text("finance.match.tagged", { count: formatFinanceNumber(tagged, locale) }, tagged),
    );
  }
  const caption = words.join(text("finance.caption.separator"));
  return {
    kind: "figure",
    caption,
    percent,
    sortValue: (matched * 100) / total,
    exportValue: caption,
    searchText: caption,
  };
};
