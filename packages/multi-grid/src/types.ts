import type { GridApi } from "@bmesh/core";

/**
 * The grids of a link. `GridApi<TRow>` is invariant, so each grid keeps its own row type here
 * instead of needing a cast to `GridApi<unknown>`.
 */
export type LinkedGrids<TRows extends readonly unknown[]> = {
  readonly [K in keyof TRows]: GridApi<TRows[K]>;
};
