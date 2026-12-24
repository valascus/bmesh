/**
 * The rows of a form. The app owns their values, rules and errors (react-hook-form, or `createDraftStore`), and
 * says here how to reach them. The rules for a source that row mode uses; `checkDraftSource` of
 * `@bmesh/editing/testing` tests them:
 *
 * 1. `getRow` gives another object after a change of the row and the same one otherwise; `getRowIds` the same
 *    array until rows come, go or move. Both are of now, also inside `batch`.
 * 2. `restoreRow` writes the row as given and clears its errors. Then it calculates what is calculated, in
 *    every row; what the form only fills in for a choice is not filled in again.
 * 3. `getErrors` is about the values of now: the answer of a check about older ones writes no error.
 * 4. A check may throw. It has no timeout: the row stays open until the user types or cancels.
 */
export interface DraftSource<TRow> {
  getRowIds(): readonly string[];
  /** Does not throw for a row that is gone; what it gives then is not used. */
  getRow(rowId: string): TRow;
  /** `columnId`: the field of the row that the column shows. Text that is no value ("12x") comes as typed. */
  setField(rowId: string, columnId: string, value: unknown): void;
  /** Resolving false keeps the row editing. */
  validateRow(rowId: string): Promise<boolean> | boolean;
  /** Without it `validateRow` is asked for each row. */
  validateAll?(): Promise<boolean> | boolean;
  /** By field of the row. The error of a field without a column is shown for the row. */
  getErrors(rowId: string): Readonly<Record<string, string>>;
  getRootError?(): string | undefined;
  /** Any change: values, rows, errors. */
  subscribe(listener: () => void): () => void;
  /** For speed only: without it every field on screen compares its value on each key. */
  subscribeRow?(rowId: string, listener: () => void): () => void;
  restoreRow(rowId: string, snapshot: TRow): void;
  /**
   * What the form got last for the row from outside, and not by the user, as from a reset with the answer of a
   * server: another object each time. Escape goes back to it when that came after the row was opened. A form
   * whose rows are never replaced does not need it.
   */
  getBase?(rowId: string): TRow | undefined;
  /** Returns the new draft id, or "" when the source refused (for example at `limits.max`). */
  insert?(index: number, row: TRow): string;
  /** Returns the new draft id, or "" when the source refused (unknown row, or at `limits.max`). */
  duplicate?(rowId: string): string;
  remove?(rowId: string): void;
  isEmpty?(rowId: string): boolean;
  /** Runs many changes, as those of a paste, and tells of them once, at its end. */
  batch?(run: () => void): void;
  /** min/max rows (form tables). */
  readonly limits?: { readonly min?: number; readonly max?: number };
}

/** The value kind of a pasteable column. `money` and `number` share one exact-decimal normaliser. */
export type PasteColumnKind = "text" | "money" | "number" | "date" | "select";

export interface PasteColumn {
  readonly id: string;
  readonly kind: PasteColumnKind;
  /** Labels a `select` column accepts. Matching is case-insensitive; the canonical label is returned. */
  readonly options?: readonly string[];
  /** false for fixed-side or otherwise non-creatable columns: the paste skips them. Default true. */
  readonly creatable?: boolean;
  /** false for hidden columns: the paste ignores them entirely. Default true. */
  readonly visible?: boolean;
}

export type PasteErrorCode =
  | "too-large"
  | "invalid-input"
  | "unknown-start-column"
  | "no-creatable-columns"
  | "unknown-option"
  | "invalid-number"
  | "invalid-date"
  | "too-long";

export interface PasteError {
  readonly code: PasteErrorCode;
  /** Index into `PasteGridResult.rows`; null for an error about the whole paste. */
  readonly row: number | null;
  readonly columnId: string | null;
  /** The raw cell text, trimmed and capped; absent for whole-paste errors. */
  readonly value?: string;
  /** Catalog message in the paste locale. */
  readonly message: string;
}

export interface PasteGridResult {
  /**
   * Normalised cells per pasted row, aligned with `columnIds`. A row can be shorter than
   * `columnIds` (the cells it does not cover are left untouched). `null` is an empty cell (it
   * clears the field) or one that failed normalisation (see `errors`).
   */
  readonly rows: readonly (readonly (string | null)[])[];
  /** The target column of each cell position: the creatable visible columns from the start column. */
  readonly columnIds: readonly string[];
  /** More than `maxRows` rows were pasted; the excess was dropped. */
  readonly truncated: boolean;
  /** Non-creatable columns the pasted cells would have spanned, in display order. */
  readonly skippedColumns: readonly string[];
  /** Pasted cells beyond the last available column, dropped. */
  readonly droppedCells: number;
  readonly errors: readonly PasteError[];
}
