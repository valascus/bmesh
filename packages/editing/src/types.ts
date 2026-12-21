/** Host owns values and validation (react-hook-form, or `createDraftStore`). Master plan §7.16. */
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
  /** Per-row subscription; `createDraftStore` implements it so PF-TYPE holds at 500 drafts. */
  subscribeRow?(rowId: string, listener: () => void): () => void;
  restoreRow(rowId: string, snapshot: TRow): void;
  /** Returns the new draft id, or "" when the source refused (for example at `limits.max`). */
  insert?(index: number, row: TRow): string;
  /** Returns the new draft id, or "" when the source refused (unknown row, or at `limits.max`). */
  duplicate?(rowId: string): string;
  remove?(rowId: string): void;
  isEmpty?(rowId: string): boolean;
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
