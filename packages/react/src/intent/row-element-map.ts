import { createContext, useContext } from "react";

export type RowElementMap = Map<string, HTMLElement>;

const RowElementMapContext = /*#__PURE__*/ createContext<RowElementMap | null>(null);

export const RowElementMapProvider = RowElementMapContext.Provider;

/** Only for what is inside `<BMesh.Root>`, which provides it; the parts check that they are. */
export const useRowElementMap = (): RowElementMap => useContext(RowElementMapContext)!;
