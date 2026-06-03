import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { buildExcelWorkbook } from "./build-excel-workbook";

// ExcelJS types `xlsx.load` as accepting a Node `Buffer`, but it accepts a Uint8Array at
// runtime. Cast to the method's own parameter type so the test stays Node-global-free
// (the package builds `--platform neutral`).
const loadBytes = (workbook: ExcelJS.Workbook, bytes: Uint8Array): Promise<ExcelJS.Workbook> =>
  workbook.xlsx.load(bytes as unknown as Parameters<typeof workbook.xlsx.load>[0]);

describe("buildExcelWorkbook", () => {
  it("writes a header row and native-typed cells (numbers and Dates stay typed)", async () => {
    const when = new Date("2026-01-01T00:00:00.000Z");
    const bytes = await buildExcelWorkbook({
      sheetName: "Export",
      header: ["amount", "when", "label"],
      rows: [[-5, when, "=cmd"]],
    });

    const workbook = new ExcelJS.Workbook();
    await loadBytes(workbook, bytes);
    const sheet = workbook.getWorksheet("Export");
    expect(sheet?.getRow(1).values).toEqual([undefined, "amount", "when", "label"]);

    const dataRow = sheet?.getRow(2);
    expect(dataRow?.getCell(1).value).toBe(-5); // number stays numeric, NOT formula-quoted
    expect(dataRow?.getCell(2).value).toBeInstanceOf(Date);
    expect(dataRow?.getCell(3).value).toBe("'=cmd"); // string cell IS formula-sanitized
  });

  it("applies a tone fill when toneByCell is provided", async () => {
    const bytes = await buildExcelWorkbook({
      sheetName: "Export",
      header: ["amount"],
      rows: [[10]],
      toneByCell: (rowIndex, colIndex) =>
        rowIndex === 0 && colIndex === 0 ? "success" : undefined,
    });
    const workbook = new ExcelJS.Workbook();
    await loadBytes(workbook, bytes);
    const fill = workbook.getWorksheet("Export")?.getRow(2).getCell(1).fill;
    expect(fill).toMatchObject({
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FFE6F4EA" },
    });
  });

  // Finding 4: per-type cell-value branches of toCellValue (boolean / bigint / null / undefined).
  it("preserves boolean cells natively and serializes bigint and nullish cells", async () => {
    const bytes = await buildExcelWorkbook({
      sheetName: "Types",
      header: ["flag", "big", "missing", "absent"],
      rows: [[true, 9007199254740993n, null, undefined]],
    });
    const workbook = new ExcelJS.Workbook();
    await loadBytes(workbook, bytes);
    const dataRow = workbook.getWorksheet("Types")?.getRow(2);

    // Boolean stays a NATIVE boolean (not coerced to "true"/1).
    expect(dataRow?.getCell(1).value).toBe(true);
    expect(typeof dataRow?.getCell(1).value).toBe("boolean");
    // bigint -> its string form (XLSX has no native bigint), preserving precision beyond 2^53.
    expect(dataRow?.getCell(2).value).toBe("9007199254740993");
    // null and undefined -> empty cell (ExcelJS reads an unset cell value as null).
    expect(dataRow?.getCell(3).value).toBeNull();
    expect(dataRow?.getCell(4).value).toBeNull();
  });

  // Finding 4: the multi-tone fill matrix — at least two distinct tones map to their fills.
  it("maps multiple distinct tones to their respective fills", async () => {
    const bytes = await buildExcelWorkbook({
      sheetName: "Tones",
      header: ["a", "b", "c"],
      rows: [[1, 2, 3]],
      toneByCell: (_rowIndex, colIndex) =>
        colIndex === 0 ? "success" : colIndex === 1 ? "danger" : undefined,
    });
    const workbook = new ExcelJS.Workbook();
    await loadBytes(workbook, bytes);
    const dataRow = workbook.getWorksheet("Tones")?.getRow(2);

    expect(dataRow?.getCell(1).fill).toMatchObject({
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FFE6F4EA" }, // success
    });
    expect(dataRow?.getCell(2).fill).toMatchObject({
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FFFCE8E6" }, // danger — distinct from success
    });
    // No tone -> no fill written (an unset fill round-trips as undefined).
    expect(dataRow?.getCell(3).fill).toBeUndefined();
  });

  // Finding 5: native numbers stay TYPED numeric (unquoted) while formula-like STRINGS are
  // prefix-quoted — proving the sanitizer only touches string cells, never native numbers/dates.
  it("keeps native numbers numeric and prefix-quotes only formula-like string cells", async () => {
    const bytes = await buildExcelWorkbook({
      sheetName: "Injection",
      header: ["num", "eq", "plus", "minus", "at"],
      // -5 is a NATIVE number; "=5"/"+1"/"-cmd"/"@x" are strings that look formula-like.
      rows: [[-5, "=5", "+1", "-cmd", "@x"]],
    });
    const workbook = new ExcelJS.Workbook();
    await loadBytes(workbook, bytes);
    const dataRow = workbook.getWorksheet("Injection")?.getRow(2);

    // Native number: typed numeric, unquoted, negative sign intact.
    expect(dataRow?.getCell(1).value).toBe(-5);
    expect(typeof dataRow?.getCell(1).value).toBe("number");
    // Formula-like strings: each prefix-quoted so a spreadsheet will not evaluate them.
    expect(dataRow?.getCell(2).value).toBe("'=5");
    expect(dataRow?.getCell(3).value).toBe("'+1");
    expect(dataRow?.getCell(4).value).toBe("'-cmd");
    expect(dataRow?.getCell(5).value).toBe("'@x");
  });
});
