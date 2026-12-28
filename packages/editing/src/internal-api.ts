import type { GridApi } from "@bmesh/core";
import type { InternalGridApi } from "@bmesh/core/internal";

/** The one place where this package looks behind the public type of a grid. It is the same object. */
export const internalOf = <TRow>(api: GridApi<TRow>): InternalGridApi<TRow> =>
  api as InternalGridApi<TRow>;
