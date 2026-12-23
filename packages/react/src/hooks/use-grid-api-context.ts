import { createContext, useContext } from "react";
import type { GridApi } from "@bmesh/core";
import type { CustomRendererRegistry } from "../types/react-column-overlay";

interface BMeshContextValue<TRow> {
  api: GridApi<TRow>;
  customRenderers: CustomRendererRegistry<TRow>;
}

export const BMeshContext = /*#__PURE__*/ createContext<BMeshContextValue<unknown> | null>(null);

export const BMeshProvider = BMeshContext.Provider;

export const useGridApiContext = <TRow>(): GridApi<TRow> => {
  const ctx = useContext(BMeshContext);
  if (!ctx) {
    throw new Error("<BMesh> context is missing - call this hook inside a <BMesh> subtree.");
  }
  return ctx.api as GridApi<TRow>;
};

/** For a component that has called `useGridApiContext`, which checks the context. */
export const useCustomRenderers = <TRow>(): CustomRendererRegistry<TRow> =>
  useContext(BMeshContext)!.customRenderers as CustomRendererRegistry<TRow>;
