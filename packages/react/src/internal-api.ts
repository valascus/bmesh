import type { GridApi } from "@bmesh/core";
import type { InternalGridApi } from "@bmesh/core/internal";
import { useGridApiContext } from "./hooks/use-grid-api-context";

/** The one place where this package looks behind the public type of a grid: it is the same object. */
export const internalOf = <TRow>(api: GridApi<TRow>): InternalGridApi<TRow> =>
  api as InternalGridApi<TRow>;

/** `useGridApiContext` for the parts of the shell. */
export const useInternalApi = useGridApiContext as <TRow>() => InternalGridApi<TRow>;
