import type { ActionBase } from "@hbfs-grid/core";

/**
 * The finance tone palette is the same closed set as @hbfs-grid/core's action/cell tone. Deriving it from
 * core (rather than redeclaring the union) means the two can never drift: if core adds/removes a
 * tone, this type — and the FINANCE_TONES assertion below — track it.
 */
export type FinanceTone = NonNullable<ActionBase["tone"]>;

export const FINANCE_TONES = [
  "danger",
  "success",
  "warning",
  "info",
  "neutral",
] as const satisfies readonly FinanceTone[];

export const toneClassName = (tone: FinanceTone): `hbfs-grid-cell-tone-${FinanceTone}` =>
  `hbfs-grid-cell-tone-${tone}`;
