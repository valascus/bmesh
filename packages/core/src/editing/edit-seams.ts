/**
 * Editing render seams (master plan §7.16, phase v2-02). TYPES ONLY: the contract P2 stream (c)
 * and the editing package code against. Not exported from the package index yet; the runtime
 * (`createEditSeams`) and the `GridApi` wiring land with stream (c).
 *
 * On GridApi, so `api.startEdit` = `EditSeams.startEdit`.
 */
import type { AdapterResult } from "../adapter/errors";

export type EditTrigger = "enter" | "f2" | "dblclick" | "double-tap" | "type" | "delete" | "api";
export type EditPhase = "editing" | "saving" | "error"; // no state = idle
export interface CellEditState {
  readonly rowId: string;
  readonly columnId: string;
  readonly phase: EditPhase;
  /** The user's unsaved value: shown in "saving"/"error", seeds the editor on reopen. */
  readonly draft?: unknown;
  readonly error?: string; // validation or server text
  readonly token: number;
}
export type EditRejectReason =
  | "no-controller"
  | "column-not-editable"
  | "row-locked"
  | "not-a-data-row"
  | "controller-declined";
export interface EditorBinding<TRow> {
  readonly row: TRow;
  readonly value: unknown;
  readonly error: string | undefined;
  readonly disabled: boolean;
  setValue(value: unknown): void;
  setField(columnId: string, value: unknown): void;
  commit(): void;
  cancel(): void;
}
export interface EditController<TRow> {
  canEdit(rowId: string, columnId: string): boolean; // sync, pure
  /** true = consumed: an editor is now open on that cell. */
  activate(rowId: string, columnId: string, trigger: EditTrigger, seed?: string): boolean;
  bind(rowId: string, columnId: string): EditorBinding<TRow>;
}
export interface EditSeams<TRow> {
  getCellEditState(rowId: string, columnId: string): CellEditState | undefined;
  subscribeCellEdit(rowId: string, columnId: string, cb: () => void): () => void;
  /** Single writer: the attached controller. undefined clears. Notifies only that cell. */
  setCellEditState(
    rowId: string,
    columnId: string,
    state: Omit<CellEditState, "rowId" | "columnId"> | undefined,
  ): void;
  /** One controller per grid; a second attach returns err({ kind: "validation" }). */
  attachEditController(controller: EditController<TRow>): AdapterResult<() => void>;
  /** The one gate: column.editable(row) ∧ ¬isRowLocked(row) ∧ data row ∧ controller attached ∧ controller.canEdit. */
  canEdit(rowId: string, columnId: string): boolean;
  /** api.startEdit. Same gate; on failure emits events.editRejected and returns err. */
  startEdit(rowId: string, columnId: string): AdapterResult<void>;
  /** Rows with an OPEN editor only (cell mode ≤ 1; row mode = rows being edited). */
  getRetainedRowIds(): ReadonlySet<string>;
  /** Draft band registration; draft rows are outside the Query (INV-18). */
  attachDraftSource(source: DraftSource<TRow> | undefined): void;
}

/**
 * Host owns values and validation (react-hook-form, or createDraftStore). Declared here because
 * `EditSeams.attachDraftSource` needs it and core must not depend on the editing package
 * (§7.16 places it in `packages/editing/src/types.ts`, which re-exports this type).
 */
export interface DraftSource<TRow> {
  getRowIds(): readonly string[];
  getRow(rowId: string): TRow;
  setField(rowId: string, columnId: string, value: unknown): void;
  /** Resolving false keeps the row editing. */
  validateRow(rowId: string): Promise<boolean> | boolean;
  validateAll?(): Promise<boolean> | boolean;
  getErrors(rowId: string): Readonly<Record<string, string>>;
  getRootError?(): string | undefined;
  subscribe(listener: () => void): () => void;
  /** Per-row subscription; createDraftStore implements it so PF-TYPE holds at 500 drafts. */
  subscribeRow?(rowId: string, listener: () => void): () => void;
  restoreRow(rowId: string, snapshot: TRow): void;
  insert?(index: number, row: TRow): string;
  duplicate?(rowId: string): string;
  remove?(rowId: string): void;
  isEmpty?(rowId: string): boolean;
  /** min/max rows (form tables). */
  readonly limits?: { readonly min?: number; readonly max?: number };
}
