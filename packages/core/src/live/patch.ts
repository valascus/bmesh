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
      index: number;
    }
  | {
      kind: "row-delete";
      rowId: string;
      row: TRow;
      index: number;
    }
  | {
      kind: "row-move";
      rowId: string;
      fromIndex: number;
      toIndex: number;
    };

export interface PatchObserver<TRow> {
  onPatches?: (patches: readonly Patch<TRow>[]) => void;
  onInvalidate?: (reason?: string) => void;
}
