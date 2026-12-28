import type { Adapter, GridApi } from "@bmesh/core";

/**
 * What `useGridApi({ editing })` asks of an editing package, and all that this package knows of one:
 * `useCellEditing` of `@bmesh/editing/react` gives it. A saved row gets into a grid through its adapter
 * only (ADR-0025), so the grid has to be made over an adapter that the editing listens to.
 */
export interface GridEditing<TRow> {
  /**
   * Makes a grid with `make` over the connected adapter, and connects each adapter that the grid gets
   * later. Called while React renders, also for grids that React drops: it has no effect on anything else.
   */
  connectGrid(
    adapter: Adapter<TRow>,
    make: (adapter: Adapter<TRow>) => GridApi<TRow>,
  ): GridApi<TRow>;
  /** A grid made by `connectGrid` is on the page; the returned function says that it is not any more. */
  bindGrid(api: GridApi<TRow>): () => void;
}
