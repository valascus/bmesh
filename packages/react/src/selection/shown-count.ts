import type { GridApi } from "@bmesh/core";

export interface ShownCount {
  /** `undefined` when the number is not known: show or say no number then. */
  readonly count: number | undefined;
  readonly precision: "exact" | "approximate" | "none";
}

/**
 * The number of selected rows as it may be shown (INV-7). A ticked group that the server does not
 * count (E-67) is missing from the number, so there is none to show.
 */
export const shownCount = <TRow>(api: GridApi<TRow>): ShownCount => {
  const { value, precision } = api.getSelectionCount();
  if (precision === "exact") return { count: value, precision };
  const { rules } = api.getSnapshot().selection;
  const uncounted = [...rules.values()].some((rule) => rule.count === null);
  return precision === "unknown" || uncounted
    ? { count: undefined, precision: "none" }
    : { count: value, precision };
};
