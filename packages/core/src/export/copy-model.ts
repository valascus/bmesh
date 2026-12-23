import type { GridError } from "../adapter/errors";

/** What came of a copy (master plan §8.13.1, INV-4). */
export type CopyOutcome =
  | "copied"
  /** The browser has no clipboard for this page, refused it, or the page lost the focus. */
  | "blocked"
  /** More rows than can be copied at once. */
  | "refused"
  /** There is no focused cell and no range, or no value in it. */
  | "empty"
  /** The rows could not be read, or they changed while they were read. */
  | "failed"
  /** A newer copy took its place, the view changed, or the caller gave it up. */
  | "aborted";

export interface CopyCellsResult {
  readonly outcome: CopyOutcome;
  /** What is on the clipboard now; 0 unless `copied`. */
  readonly cells: number;
  readonly rows: number;
  /** Rows of the range without cells of their own: groups, details. */
  readonly skippedRows: number;
  /** The text. After `blocked` an app can offer it another way. */
  readonly text?: string | undefined;
  /** Live changes wait, and rows that were not loaded came as the server has them now. */
  readonly newerThanScreen?: true;
  /** Cells with a value on screen that is not saved: what was copied is the saved one. */
  readonly unsavedCells?: number;
  readonly error?: GridError | undefined;
}

export interface CopyCellsOptions {
  readonly signal?: AbortSignal;
  /** Rows that were not loaded, while they are read. */
  readonly onProgress?: (progress: { readonly read: number; readonly total: number }) => void;
  /** Says what happens, for a screen reader. The grid passes its live region. */
  readonly announce?: (message: string) => void;
}
