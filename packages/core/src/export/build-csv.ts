import { cellText, type OutputType } from "./cell-text";

export interface CsvBuilderOptions {
  /** Field delimiter. Default ",". */
  delimiter?: string;
  /** Prepend a UTF-8 BOM (U+FEFF). Default false. */
  bom?: boolean;
  /** Record separator. Default "\r\n" (RFC-4180). */
  newline?: "\r\n" | "\n";
}

export interface BuildCsvInput {
  header: readonly string[];
  /** Each cell is already RAW (native). The builder owns stringify + sanitize + quote. */
  rows: readonly (readonly unknown[])[];
  /**
   * The type of each column (§7.17): amounts are never guarded against formulas, and a date of a
   * `date` column is its day. Without it every string is guarded as text, and a `Date` is ISO.
   */
  columnTypes?: readonly OutputType[];
  options?: CsvBuilderOptions;
}

/** A line with nothing on it is no record for most readers: the only cell of a row, when it is empty. */
export const EMPTY = '""';

export const quoteField = (field: string, delimiter: string): string =>
  /["\r\n]/.test(field) || field.includes(delimiter) ? `"${field.replaceAll('"', '""')}"` : field;

export const buildCsv = ({ header, rows, columnTypes, options }: BuildCsvInput): string => {
  const delimiter = options?.delimiter ?? ",";
  const newline = options?.newline ?? "\r\n";
  const encodeRow = (cells: readonly unknown[]): string =>
    cells
      .map((cell, i) => quoteField(cellText(cell, columnTypes?.[i]), delimiter))
      .join(delimiter) || EMPTY;

  const lines = [
    header.map((label) => quoteField(label, delimiter)).join(delimiter),
    ...rows.map(encodeRow),
  ];
  const body = lines.join(newline);
  return options?.bom ? `﻿${body}` : body;
};
