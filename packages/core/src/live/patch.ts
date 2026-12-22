import type { GroupUpdatePatch } from "../group-tree/group-tree";
import type { Field } from "../columns/column-def";

export type Patch<TRow> =
  | {
      kind: "cell-update";
      rowId: string;
      field: Field<TRow>;
      value: unknown;
      previousValue: unknown;
    }
  | {
      kind: "row-update";
      rowId: string;
      row: TRow;
      previousRow: TRow;
    }
  | {
      kind: "row-insert";
      rowId: string;
      row: TRow;
      /** Index in the adapter-authoritative materialized view, or raw adapter order before any query is active. */
      index: number;
    }
  | {
      kind: "row-delete";
      rowId: string;
      row: TRow;
      /** Index in the adapter-authoritative materialized view, or raw adapter order before any query is active. */
      index: number;
    }
  | {
      kind: "row-move";
      rowId: string;
      /** Previous index in the adapter-authoritative materialized view, or raw adapter order before any query is active. */
      fromIndex: number;
      /** Next index in the adapter-authoritative materialized view, or raw adapter order before any query is active. */
      toIndex: number;
    };

/**
 * What an adapter may push. A `group-update` carries new counts, aggregates or meta of one loaded
 * group and repaints that group row only: nothing collapses and nothing is requested.
 * `rowCount: 0` removes the group. A group that is not loaded is ignored.
 */
export type LivePatch<TRow> = Patch<TRow> | GroupUpdatePatch<unknown>;

export interface PatchObserver<TRow> {
  onPatches?: (patches: readonly LivePatch<TRow>[]) => void;
  /** Invalidations are authoritative and should be handled by refetching instead of applying patches. */
  onInvalidate?: (reason?: string) => void;
}

export type PatchChangeDirection = "up" | "down" | "neutral";

/**
 * The transient delta a live patch produced for a single (rowId, field) cell.
 * `previousValue` is the value before the *first* coalesced patch in the burst;
 * `value` is the value after the *last* patch. `direction` is the net comparison
 * (numeric ordering when both ends are finite numbers, otherwise `neutral`).
 */
export interface LastChange {
  previousValue: unknown;
  value: unknown;
  direction: PatchChangeDirection;
}
