import { pastedCell, splitCopied, type BMeshMessages } from "@bmesh/core";
import { editingMessage } from "./messages";
import { DEFAULT_MAX_CELL_CHARS, normaliseCell } from "./normalise";
import type { PasteColumn, PasteError, PasteErrorCode, PasteGridResult } from "./types";

export const DEFAULT_MAX_PASTE_ROWS = 500;
export const DEFAULT_MAX_PASTE_BYTES = 1_048_576;

export interface ParsePasteGridContext {
  /** The visible columns in display order. Hidden (`visible: false`) columns are ignored. */
  readonly columns: readonly PasteColumn[];
  /** The column of the cell the user pasted into. */
  readonly startColumnId: string;
  /** BCP 47 locale: decimal and grouping separators, day/month order. */
  readonly locale: string;
  /**
   * The text is the copy of a grid, `isCopiedCells(event.clipboardData)`: its amounts have a point as decimal
   * separator, and its quoted cells may have tabs and lines. Without it the text is read by the `locale`.
   */
  readonly copied?: boolean;
  /** Rows kept per paste; the excess sets `truncated`. Default 500. */
  readonly maxRows?: number;
  /** Characters kept per text cell; longer non-text cells fail. Default 200. */
  readonly maxCellChars?: number;
  /** Largest clipboard text accepted, in UTF-8 bytes. Default 1 MiB (1,048,576). */
  readonly maxBytes?: number;
  /** Catalog overrides for the error messages. */
  readonly messages?: BMeshMessages;
}

/** A clipboard worth parsing as a grid: it contains a TAB or a newline (a plain value pastes as usual). */
export const isGridPaste = (text: string): boolean => /[\t\n]/.test(text.trim());

const exceedsBytes = (text: string, maxBytes: number): boolean => {
  if (text.length > maxBytes) return true; // every UTF-16 unit takes at least one UTF-8 byte
  if (text.length * 3 <= maxBytes) return false; // and at most three: no need of a `TextEncoder`
  return new TextEncoder().encode(text).length > maxBytes;
};

/** A limit that the app gave, when it is one. */
export const positiveInt = (value: number | undefined, fallback: number): number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback;

const refused = (error: PasteError): PasteGridResult => ({
  rows: [],
  columnIds: [],
  truncated: false,
  skippedColumns: [],
  droppedCells: 0,
  errors: [error],
});

/**
 * Parses clipboard text into normalised cells for draft rows (master plan §7.16, §8.12.6, R-PRO-16).
 * CR is removed, trailing blank lines are dropped, and TAB/newline values are spread from
 * `startColumnId` over the visible creatable columns in display order (non-creatable columns are
 * reported in `skippedColumns`). Bounded (R-NFR-12): at most `maxRows` rows (the excess sets
 * `truncated`), text cells capped at `maxCellChars`, and text over `maxBytes` is refused with a
 * `too-large` error and no rows. Cells that do not normalise (unknown option, bad number or date)
 * become `null` plus a per-cell error, never a silent drop. Never throws, whatever the input.
 */
export const parsePasteGrid = (text: string, context: ParsePasteGridContext): PasteGridResult => {
  const locale = typeof context?.locale === "string" ? context.locale : "en-GB";
  const msg = { locale, ...(context?.messages ? { messages: context.messages } : {}) };
  try {
    return parse(text, context, locale, msg);
  } catch {
    return refused({
      code: "invalid-input",
      row: null,
      columnId: null,
      message: editingMessage("editing.paste.invalidInput", {}, msg),
    });
  }
};

const parse = (
  text: string,
  context: ParsePasteGridContext,
  locale: string,
  msg: { readonly locale: string; readonly messages?: BMeshMessages },
): PasteGridResult => {
  const maxRows = positiveInt(context.maxRows, DEFAULT_MAX_PASTE_ROWS);
  const maxCellChars = positiveInt(context.maxCellChars, DEFAULT_MAX_CELL_CHARS);
  const maxBytes = positiveInt(context.maxBytes, DEFAULT_MAX_PASTE_BYTES);
  const wholePaste = (code: PasteErrorCode, key: Parameters<typeof editingMessage>[0], vars = {}) =>
    refused({ code, row: null, columnId: null, message: editingMessage(key, vars, msg) });

  if (typeof text !== "string") throw new TypeError(); // `parsePasteGrid` says so
  if (exceedsBytes(text, maxBytes)) {
    return wholePaste("too-large", "editing.paste.tooLarge", { limit: maxBytes });
  }

  const visible = (Array.isArray(context.columns) ? context.columns : []).filter(
    (column) => column.visible !== false,
  );
  const startIndex = visible.findIndex((column) => column.id === context.startColumnId);
  if (startIndex < 0) return wholePaste("unknown-start-column", "editing.paste.unknownColumn");
  const targets = visible.slice(startIndex);
  const creatable = targets.filter((column) => column.creatable !== false);
  if (creatable.length === 0) {
    return wholePaste("no-creatable-columns", "editing.paste.noCreatableColumns");
  }

  // What a grid copied has a point as decimal separator, whatever the locale of the page.
  const from = context.copied ? "en-GB" : locale;
  const lines = splitCopied(text, context.copied);
  while (lines.length > 0 && lines.at(-1)!.every((cell) => cell.trim() === "")) lines.pop();
  const truncated = lines.length > maxRows;
  if (truncated) lines.length = maxRows;

  const rows: (readonly (string | null)[])[] = [];
  const errors: PasteError[] = [];
  let widest = 0;
  let droppedCells = 0;
  for (const [rowIndex, cells] of lines.entries()) {
    const width = Math.min(cells.length, creatable.length);
    droppedCells += cells.length - width;
    widest = Math.max(widest, width);
    const out: (string | null)[] = [];
    for (let col = 0; col < width; col += 1) {
      const column = creatable[col]!;
      const raw = pastedCell(cells[col]!);
      const result = normaliseCell(column, raw, { locale: from, maxCellChars });
      if (result.ok) {
        out.push(result.value);
        continue;
      }
      out.push(null);
      errors.push({
        code: result.code,
        row: rowIndex,
        columnId: column.id,
        value: raw.trim().slice(0, maxCellChars),
        message: editingMessage(
          result.code === "unknown-option"
            ? "editing.paste.unknownOption"
            : result.code === "invalid-date"
              ? "editing.paste.invalidDate"
              : result.code === "too-long"
                ? "editing.paste.cellTooLong"
                : "editing.paste.invalidNumber",
          { value: raw.trim().slice(0, 40), max: maxCellChars },
          msg,
        ),
      });
    }
    rows.push(out);
  }

  const columnIds = creatable.slice(0, widest).map((column) => column.id);
  const spanEnd = targets.indexOf(creatable[widest - 1]!); // -1 when nothing was pasted
  const skippedColumns = targets
    .slice(0, spanEnd + 1)
    .filter((column) => column.creatable === false)
    .map((column) => column.id);

  return { rows, columnIds, truncated, skippedColumns, droppedCells, errors };
};
