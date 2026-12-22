import { geometryOf, type GridApi } from "@bmesh/core";
import type { LinkedGrids } from "./types";

export interface LinkScrollXOptions {
  /** On enable, the grid whose offset is copied to the others (default index 0). */
  readonly initialFrom?: number;
}

/** Offsets closer than this are the same position. */
const EPSILON_PX = 0.5;
const near = (a: number, b: number): boolean => Math.abs(a - b) < EPSILON_PX;

/**
 * Links the horizontal scroll offset of N mounted grids, in pixels; each browser scroller clamps
 * to its own width. Vertical scroll is never linked.
 *
 * Runs on `events.scroll`, which fires at most once per frame, and writes the other scrollers
 * directly: no React state and no fetch. The offset each grid ended up at is remembered, so the
 * scroll event a write causes (also a clamped one) is recognised and not sent back.
 */
export const linkScrollX = <TRows extends readonly unknown[]>(
  apis: LinkedGrids<TRows>,
  options: LinkScrollXOptions = {},
): (() => void) => {
  const grids = [...new Set(apis as unknown as readonly GridApi<unknown>[])].map((api) => {
    const geometry = geometryOf(api);
    return { api, geometry, settled: geometry.getScrollLeft() };
  });
  type LinkedGrid = (typeof grids)[number];

  const spread = (source: LinkedGrid): void => {
    for (const target of grids) {
      if (target === source || near(target.settled, source.settled)) continue;
      target.geometry.setScrollLeft(source.settled, { origin: "link" });
      target.settled = target.geometry.getScrollLeft();
    }
  };

  const first = grids[options.initialFrom ?? 0];
  if (grids.length < 2 || first === undefined) return () => {};
  spread(first);

  const unsubscribes = grids.map((grid) =>
    grid.api.events.scroll.subscribe(({ scrollLeft }) => {
      // Own echo, or a vertical scroll: no DOM read.
      if (near(scrollLeft, grid.settled)) return;
      // The event can be older than a link write of this same frame; the scroller has the truth.
      const current = grid.geometry.getScrollLeft();
      if (near(current, grid.settled)) return;
      grid.settled = current;
      spread(grid);
    }),
  );
  return () => {
    for (const unsubscribe of unsubscribes) unsubscribe();
  };
};
