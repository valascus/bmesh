import { createContext, useContext } from "react";
import type { GridApi } from "@hbfs-grid/core";
import type { CustomRendererRegistry } from "../types/react-column-overlay";

interface HBFSGridContextValue<TRow> {
  api: GridApi<TRow>;
  customRenderers: CustomRendererRegistry<TRow>;
}

const HBFSGridContext = createContext<HBFSGridContextValue<unknown> | null>(null);

export const HBFSGridProvider = HBFSGridContext.Provider;

export const useGridApiContext = <TRow>(): GridApi<TRow> => {
  const ctx = useContext(HBFSGridContext);
  if (!ctx) {
    throw new Error("<HBFSGrid> context is missing - call this hook inside a <HBFSGrid> subtree.");
  }
  return ctx.api as GridApi<TRow>;
};

export const useCustomRenderers = <TRow>(): CustomRendererRegistry<TRow> => {
  const ctx = useContext(HBFSGridContext);
  if (!ctx) {
    throw new Error("<HBFSGrid> context is missing.");
  }
  return ctx.customRenderers as CustomRendererRegistry<TRow>;
};
