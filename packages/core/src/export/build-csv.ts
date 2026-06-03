import { sanitizeFormula } from "./sanitize-formula";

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
  options?: CsvBuilderOptions;
}

const stringifyCell = (value: unknown): string => {
  if (value == null) return "";
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") return sanitizeFormula(value);
  // Numbers/booleans/bigints are native, non-string output: never formula-quoted.
  return String(value);
};

const quoteField = (field: string, delimiter: string): string => {
  const needsQuote =
    field.includes(delimiter) ||
    field.includes('"') ||
    field.includes("\r") ||
    field.includes("\n");
  return needsQuote ? `"${field.replaceAll('"', '""')}"` : field;
};

export const buildCsv = ({ header, rows, options }: BuildCsvInput): string => {
  const delimiter = options?.delimiter ?? ",";
  const newline = options?.newline ?? "\r\n";
  const encodeRow = (cells: readonly unknown[]): string =>
    cells.map((cell) => quoteField(stringifyCell(cell), delimiter)).join(delimiter);

  const lines = [
    header.map((label) => quoteField(label, delimiter)).join(delimiter),
    ...rows.map(encodeRow),
  ];
  const body = lines.join(newline);
  return options?.bom ? `﻿${body}` : body;
};
