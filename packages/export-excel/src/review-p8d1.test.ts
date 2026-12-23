/** Adversarial review of P8-d1: the workbook, read by unpacking it. */
import { inflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
process.env.TZ = "Europe/Lisbon";
import { buildExcelWorkbook } from "./build-excel-workbook";

const unzip = (bytes: Uint8Array): Map<string, string> => {
  const b = Buffer.from(bytes);
  const files = new Map<string, string>();
  let at = b.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
  const count = b.readUInt16LE(at + 10);
  at = b.readUInt32LE(at + 16);
  for (let i = 0; i < count; i += 1) {
    const [method, size, n, m, k, head] = [
      b.readUInt16LE(at + 10),
      b.readUInt32LE(at + 20),
      b.readUInt16LE(at + 28),
      b.readUInt16LE(at + 30),
      b.readUInt16LE(at + 32),
      b.readUInt32LE(at + 42),
    ];
    const name = b.toString("utf8", at + 46, at + 46 + n);
    const from = head + 30 + b.readUInt16LE(head + 26) + b.readUInt16LE(head + 28);
    const data = b.subarray(from, from + size);
    files.set(name, (method ? inflateRawSync(data) : data).toString("utf8"));
    at += 46 + n + m + k;
  }
  return files;
};

describe("the workbook", () => {
  it("shows what the cells are", async () => {
    const files = unzip(
      await buildExcelWorkbook({
        header: ["=h", "amount"],
        columnTypes: ["string", "currency", "currency", "date"],
        rows: [["=1+1", "12345678901234567.89", "-5.00", new Date(2026, 6, 1)]],
      }),
    );
    const cells = [
      ...files
        .get("xl/worksheets/sheet1.xml")!
        .matchAll(/<c r="([A-Z]2)"[^>]*?(?: t="(\w+)")?[^>]*><v>([^<]*)/g),
    ].map((m) => m.slice(1, 4));
    const strings = [...files.get("xl/sharedStrings.xml")!.matchAll(/<t[^>]*>([^<]*)/g)].map(
      (m) => m[1],
    );
    const value = cells.map(([at, type, v]) => [
      at,
      type === "s" ? "text" : "number",
      type === "s" ? strings[+v!] : v,
    ]);
    expect(files.get("xl/worksheets/sheet1.xml")).not.toContain("<f>");
    // Exact digits, as text: SUM of such a column is 0 in Excel.
    expect(value.slice(0, 3)).toEqual([
      ["A2", "text", "&apos;=1+1"],
      ["B2", "text", "12345678901234567.89"],
      ["C2", "text", "-5.00"],
    ]);
  });
  it("has the day of a local date that the grid shows", async () => {
    expect(new Date(2026, 6, 1).getTimezoneOffset()).toBe(-60);
    const files = unzip(
      await buildExcelWorkbook({
        header: ["day"],
        columnTypes: ["date"],
        rows: [[new Date(2026, 6, 1)]],
      }),
    );
    const serial = Number(
      /<c r="A2"[^>]*><v>([^<]+)</.exec(files.get("xl/worksheets/sheet1.xml")!)![1],
    );
    const day = new Date(Math.round((serial - 25569) * 86_400_000)).toISOString().slice(0, 10);
    expect(day).toBe("2026-07-01");
  });
});
