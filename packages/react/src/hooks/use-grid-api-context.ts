import { createContext, useContext } from "react";
import type { GridApi } from "@hbfs-grid/core";
import type { CustomRendererRegistry } from "../types/react-column-overlay";

interface BGridContextValue<TRow> {
  api: GridApi<TRow>;
  customRenderers: CustomRendererRegistry<TRow>;
}

const BGridContext = createContext<BGridContextValue<unknown> | null>(null);

export const BGridProvider = BGridContext.Provider;

export const useGridApiContext = <TRow>(): GridApi<TRow> => {
  const ctx = useContext(BGridContext);
  if (!ctx) {
    throw new Error("<BGrid> context is missing - call this hook inside a <BGrid> subtree.");
  }
  return ctx.api as GridApi<TRow>;
};

export const useCustomRenderers = <TRow>(): CustomRendererRegistry<TRow> => {
  const ctx = useContext(BGridContext);
  if (!ctx) {
    throw new Error("<BGrid> context is missing.");
  }
  return ctx.customRenderers as CustomRendererRegistry<TRow>;
};
