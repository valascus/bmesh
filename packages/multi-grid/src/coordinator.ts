import type { GridApi } from "@hbfs-grid/core";
import { buildMatchIndex } from "./match-set";
import type {
  CreateMultiGridOptions,
  MultiGridCoordinator,
  PairEvent,
  PairedGrid,
  PartnerTier,
} from "./types";

// A classList token (no leading dot). The T0.7 composer applies it verbatim to the public
// `.hbfs-grid-row` box; the CSS selector in @hbfs-grid/themes is `.hbfs-grid-paired-highlight`.
const DEFAULT_HIGHLIGHT_CLASS = "hbfs-grid-paired-highlight";

/**
 * Classifies a partner row by render tier using public API only:
 *  - "in-window": in the current visible projection (`snapshot.rowIdByIndex`) — mounted now.
 *  - "cached": resolvable via `getRow` (it is in the row cache) but off the visible projection.
 *  - "unloaded": not in the cache (`getRow` returns `undefined`) — index unknown.
 *
 * v1 does NOT fetch unloaded partners; their highlight is still applied (it lights up when the
 * row scrolls into view because highlights ride `snapshot.highlights` on the public row box).
 */
const classifyPartner = (api: GridApi<unknown>, rowId: string): PartnerTier => {
  const snapshot = api.getSnapshot();
  if (snapshot.rowIdByIndex.includes(rowId)) return "in-window";
  return api.getRow(rowId) !== undefined ? "cached" : "unloaded";
};

export const createMultiGrid = <TLeft = unknown, TRight = unknown>(
  opts: CreateMultiGridOptions<TLeft, TRight>,
): MultiGridCoordinator => {
  const highlightClassName = opts.highlightClassName ?? DEFAULT_HIGHLIGHT_CLASS;
  const scrollPartnerIntoView = opts.scrollPartnerIntoView ?? true;
  const pairing = opts.pairing ?? "click";

  // The coordinator is row-type-agnostic (it touches only row-id-keyed API methods), so the
  // two differently-typed grids are erased to `PairedGrid<unknown>` for internal bookkeeping.
  const grids = opts.grids as readonly [PairedGrid<unknown>, PairedGrid<unknown>];
  const byName = new Map<string, PairedGrid<unknown>>();
  for (const grid of grids) {
    if (byName.has(grid.name)) {
      throw new Error(
        `createMultiGrid: both grids share the name "${grid.name}"; grid names must be unique.`,
      );
    }
    byName.set(grid.name, grid);
  }
  const gridOrder: [string, string] = [grids[0].name, grids[1].name];
  const matchIndex = buildMatchIndex(opts.matchSet, gridOrder);

  let destroyed = false;
  // Grids that currently carry our highlight class, so we can clear exactly those on replace.
  const highlightedGridNames = new Set<string>();
  const unsubscribes: (() => void)[] = [];

  // Removes our highlight class from every grid that carries it. `notify` controls whether
  // this counts as a genuine clear (fires `onClearPair`) or is the silent replace step that
  // runs at the top of `pair()` — a re-pair must not fire `onClearPair` mid-update.
  const clearHighlights = (notify: boolean): void => {
    if (highlightedGridNames.size === 0) return;
    for (const name of highlightedGridNames) {
      byName.get(name)?.api.clearHighlight(highlightClassName);
    }
    highlightedGridNames.clear();
    if (notify) opts.onClearPair?.();
  };

  const clearPair = (): void => clearHighlights(true);

  const pair = (sourceGridName: string, sourceRowId: string): void => {
    if (destroyed) return;
    clearHighlights(false); // replace-on-interaction (silent: not a genuine clear)

    const partners = matchIndex.partnersOf(sourceGridName, sourceRowId);
    if (partners.length === 0) {
      opts.onPair?.({
        sourceGridName,
        sourceRowId,
        partners: [],
        visibleCount: 0,
        hiddenCount: 0,
      });
      return;
    }

    // Group partner ids by target grid so each grid gets a single highlight call.
    const byTargetGrid = new Map<string, string[]>();
    const tiered: { gridName: string; rowId: string; tier: PartnerTier }[] = [];
    let visibleCount = 0;
    let hiddenCount = 0;

    for (const partner of partners) {
      const targetGrid = byName.get(partner.gridName);
      if (!targetGrid) continue;
      const tier = classifyPartner(targetGrid.api, partner.rowId);
      tiered.push({ gridName: partner.gridName, rowId: partner.rowId, tier });
      if (tier === "in-window") visibleCount += 1;
      else hiddenCount += 1;
      const list = byTargetGrid.get(partner.gridName);
      if (list) list.push(partner.rowId);
      else byTargetGrid.set(partner.gridName, [partner.rowId]);
    }

    for (const [gridName, rowIds] of byTargetGrid) {
      byName.get(gridName)?.api.highlight(rowIds, highlightClassName);
      highlightedGridNames.add(gridName);
    }

    if (scrollPartnerIntoView) {
      // Scroll the first in-window/cached partner of each grid into view (best-effort).
      for (const [gridName, rowIds] of byTargetGrid) {
        const target = byName.get(gridName);
        if (!target) continue;
        for (const rowId of rowIds) {
          const result = target.api.scrollToRow(rowId);
          if (result.ok) break; // first scrollable partner per grid wins
        }
      }
    }

    const event: PairEvent = {
      sourceGridName,
      sourceRowId,
      partners: tiered,
      visibleCount,
      hiddenCount,
    };
    opts.onPair?.(event);
  };

  const subscribeGrid = (grid: PairedGrid<unknown>): void => {
    if (pairing === "click") {
      unsubscribes.push(
        grid.api.events.rowClick.subscribe((event) => pair(grid.name, event.rowId)),
      );
    } else {
      unsubscribes.push(
        grid.api.events.rowFocus.subscribe((event) => {
          if (event.source === "api") return; // ignore programmatic focus to avoid loops
          pair(grid.name, event.rowId);
        }),
      );
    }
  };

  for (const grid of grids) subscribeGrid(grid);

  return {
    matchIndex,
    pair,
    clearPair,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      clearPair();
      for (const unsubscribe of unsubscribes) unsubscribe();
      unsubscribes.length = 0;
    },
  };
};
