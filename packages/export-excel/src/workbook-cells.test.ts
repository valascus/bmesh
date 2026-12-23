/** The cells of a workbook, read by unpacking it (review of P8-d1). */
import { expect, it } from "vitest";
import { buildExcelWorkbook } from "./build-excel-workbook";
import { unzip } from "./unzip.harness";

it("T-EX-19 has numbers where a number keeps every digit, and says which amounts are text", async () => {
  const amounts = [
    "-5.00",
    "1234567890123.45",
    "12345678901234567.89",
    "0.000001",
    "-0.00",
    "007",
    "=1+1",
    "",
  ];
  const bytes = await buildExcelWorkbook({
    header: ["=h", "amount"],
    columnTypes: ["string", "currency"],
    rows: amounts.map((amount, i) => [i === 0 ? "=1+1" : "-5", amount]),
  });
  const files = unzip(bytes);
  const sheet = files.get("xl/worksheets/sheet1.xml")!;
  const strings = [
    ...files.get("xl/sharedStrings.xml")!.matchAll(/<si><t[^>]*?(?:\/>|>([^<]*))/g),
  ].map((m) => m[1] ?? "");
  const cells = new Map(
    [...sheet.matchAll(/<c r="([A-Z]\d+)"([^>]*)>(?:<v>([^<]*)<\/v>)?/g)].map(([, at, how, v]) => [
      at,
      how!.includes('t="s"') ? ["text", strings[Number(v)]] : ["number", v],
    ]),
  );
  expect(sheet).not.toContain("<f>");
  expect(amounts.map((_, i) => cells.get(`B${i + 2}`))).toEqual([
    ["number", "-5"],
    ["number", "1234567890123.45"],
    ["text", "12345678901234567.89"],
    ["number", "0.000001"],
    ["text", "-0.00"],
    ["text", "007"],
    ["text", "&apos;=1+1"],
    ["text", ""],
  ]);
  // An amount that a sum in the sheet leaves out.
  expect(bytes.textAmounts).toEqual([
    [2, 1],
    [4, 1],
    [5, 1],
  ]);
  expect([cells.get("A2"), cells.get("A3")]).toEqual([
    ["text", "&apos;=1+1"],
    ["text", "&apos;-5"],
  ]);
  // The number shows the decimals that were written: 2 is "0.00", which every sheet knows.
  expect(files.get("xl/styles.xml")).toContain('numFmtId="2"');
  expect(files.get("xl/styles.xml")).toContain('formatCode="0.000000"');
});
