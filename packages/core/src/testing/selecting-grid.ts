import { createGrid } from "../grid/create-grid";
import type { CreateGridOptions, GridApi } from "../grid/grid-api";
import { scopedSelection } from "../selection/selection-store";

/** `createGrid` with row selection, for the tests that select rows. */
export const createSelectingGrid = <TRow>(options: CreateGridOptions<TRow>): GridApi<TRow> =>
  createGrid({ selection: scopedSelection(), ...options });
