import { describe, expect, it } from "vitest";
import { buildCsv } from "./build-csv";

describe("buildCsv", () => {
  const header = ["status", "amount"];

  it("quotes fields containing the delimiter, quotes, CR, or LF (RFC-4180)", () => {
    const csv = buildCsv({
      header,
      rows: [
        ["a,b", 'he said "hi"'],
        ["line1\nline2", "ok"],
      ],
    });
    expect(csv).toBe('status,amount\r\n"a,b","he said ""hi"""\r\n"line1\nline2",ok');
  });

  it("formula-quotes leading =,+,-,@ on string cells but never on native numbers", () => {
    const csv = buildCsv({ header, rows: [["=cmd", -5]] });
    expect(csv).toBe("status,amount\r\n'=cmd,-5");
  });

  it("renders Date cells as ISO strings, null/undefined as empty", () => {
    const when = new Date("2026-01-01T00:00:00.000Z");
    const csv = buildCsv({ header: ["when", "x"], rows: [[when, null]] });
    expect(csv).toBe("when,x\r\n2026-01-01T00:00:00.000Z,");
  });

  it("supports a custom delimiter and quotes fields containing it", () => {
    const csv = buildCsv({ header, rows: [["a;b", "c"]], options: { delimiter: ";" } });
    expect(csv).toBe('status;amount\r\n"a;b";c');
  });

  it("prepends a UTF-8 BOM when requested", () => {
    const csv = buildCsv({ header, rows: [["a", 1]], options: { bom: true } });
    expect(csv.charCodeAt(0)).toBe(0xfeff);
  });
});
