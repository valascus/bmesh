import type { GroupUpdatePatch } from "../group-tree/group-tree";
import type { Query } from "../adapter/query";
import type { Field } from "../columns/column-def";

/**
 * `save`: the answer of a save that the user of this grid made, or of a read that confirms one. It is
 * about the row, whatever query is on screen, and it is shown at once also when live changes wait: it is
 * the user's own act. Values of the same fields that wait from before it are dropped.
 *
 * On a move: the place of a saved row that was held back until now. It is taken at once.
 */
export type PatchOrigin = "save";

/**
 * One live change. The patches of an adapter are successive steps: each index refers to the list as it
 * is after all patches before it, in the same push and in earlier ones. A row that only shifts because
 * of another change is not a move; a move takes the row out at `fromIndex` and puts it in at
 * `toIndex` of what is left. The list is the view of the query the grid asked last (all rows that
 * match, in their order), or all rows in adapter order before any query. An adapter that does not know
 * these positions sends `onInvalidate` instead. With cursor pages a cursor follows its row: the next page
 * starts behind the last row of the page before, also when rows before it came or went. `InMemoryAdapter.setData` is a reference.
 */
export type Patch<TRow> =
  | {
      kind: "cell-update";
      rowId: string;
      field: Field<TRow>;
      value: unknown;
      previousValue: unknown;
      origin?: PatchOrigin;
    }
  | {
      kind: "row-update";
      rowId: string;
      row: TRow;
      previousRow: TRow;
      origin?: PatchOrigin;
    }
  | {
      kind: "row-insert";
      rowId: string;
      row: TRow;
      /** Where the row is now. */
      index: number;
    }
  | {
      kind: "row-delete";
      rowId: string;
      row: TRow;
      /** Where the row was, right before this step. */
      index: number;
    }
  | {
      kind: "row-move";
      rowId: string;
      /** Where the row was, right before this step. */
      fromIndex: number;
      /** Where the row is, right after this step. */
      toIndex: number;
      origin?: PatchOrigin;
    };

/**
 * What an adapter may push. A `group-update` carries new counts, aggregates or meta of one loaded
 * group and repaints that group row only: nothing collapses and nothing is requested.
 * `rowCount: 0` removes the group. A group that is not loaded is ignored.
 */
export type LivePatch<TRow> = Patch<TRow> | GroupUpdatePatch<unknown>;

export interface PatchObserver<TRow> {
  /**
   * `query`: the one that the indices are about. Without it that is the last one that the grid asked for
   * (`getRows` or `getGroupChildren`, not those with `reason.kind: "aux"`). A grid that shows another
   * one by now, such as after a sort that was undone before its answer, reads its rows again for an
   * insert, a delete, a move, or a new value of a field that its own query names. It takes other new
   * values as they are.
   *
   * An empty list says: rows changed that `query` does not show. A grid that shows `query` ignores it,
   * one that shows another query reads its rows again.
   */
  onPatches?: (patches: readonly LivePatch<TRow>[], query?: Query<TRow>) => void;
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
