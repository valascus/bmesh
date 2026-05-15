import { createContext, useContext } from "react";

export type RowElementMap = Map<string, HTMLElement>;

const RowElementMapContext = createContext<RowElementMap | null>(null);

export const RowElementMapProvider = RowElementMapContext.Provider;

export const useRowElementMap = (): RowElementMap => {
  const rowMap = useContext(RowElementMapContext);
  if (!rowMap) throw new Error("RowElementMap context missing.");
  return rowMap;
};
