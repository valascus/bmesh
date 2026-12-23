import { cellText, type ColumnType } from "@bmesh/core";
import ExcelJS from "exceljs";
import { styleCell } from "./style-cell";

export interface ExcelExportInput {
  sheetName?: string;
  header: readonly string[];
  /** Native cell values: numbers/Dates stay typed; strings are formula-sanitized. */
  rows: readonly (readonly unknown[])[];
  /** The type of each column: amounts that are decimal strings are not guarded against formulas. */
  columnTypes?: readonly ColumnType[];
  /** Optional tone token per cell (data-row index, column index) → tone. */
  toneByCell?: (rowIndex: number, colIndex: number) => string | undefined;
}

const toCellValue = (value: unknown, type?: ColumnType): ExcelJS.CellValue => {
  if (value == null) return null;
  if (value instanceof Date) return value;
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "bigint") return value.toString();
  return cellText(String(value), type);
};

/** Builds an .xlsx as bytes. ExcelJS is a peer dependency of @bmesh/export-excel. */
export const buildExcelWorkbook = async (input: ExcelExportInput): Promise<Uint8Array> => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet(input.sheetName ?? "Sheet1");

  sheet.addRow([...input.header]);

  input.rows.forEach((row, rowIndex) => {
    const excelRow = sheet.addRow(
      row.map((value, i) => toCellValue(value, input.columnTypes?.[i])),
    );
    const toneByCell = input.toneByCell;
    if (toneByCell) {
      row.forEach((_cell, colIndex) => {
        const tone = toneByCell(rowIndex, colIndex);
        if (!tone) return;
        const style = styleCell({ tone });
        if (style.fill) excelRow.getCell(colIndex + 1).fill = style.fill;
      });
    }
  });

  const buffer = await workbook.xlsx.writeBuffer();
  return new Uint8Array(buffer);
};
