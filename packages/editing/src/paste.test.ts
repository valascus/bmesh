import { describe, expect, it, vi } from "vitest";
import { createDraftStore } from "./draft-store";
import { normaliseCell, normaliseDate, normaliseNumber, normaliseText } from "./normalise";
import { isGridPaste, parsePasteGrid } from "./paste";
import type { PasteColumn } from "./types";

const columns: readonly PasteColumn[] = [
  { id: "side", kind: "select", options: ["Left", "Right"], creatable: false },
  { id: "date", kind: "date" },
  { id: "amount", kind: "money" },
  { id: "status", kind: "select", options: ["Open", "Matched", "Closed"] },
  { id: "note", kind: "text" },
];

const parse = (text: string, extra: Partial<Parameters<typeof parsePasteGrid>[1]> = {}) =>
  parsePasteGrid(text, { columns, startColumnId: "date", locale: "en-GB", ...extra });

describe("parsePasteGrid shape", () => {
  it("strips CR, drops trailing blank lines and spreads TAB values across creatable columns", () => {
    const result = parse("01/02/2026\t10.5\topen\r\n02/02/2026\t(7)\tCLOSED\thi\r\n\r\n  \n");
    expect(result.columnIds).toEqual(["date", "amount", "status", "note"]);
    expect(result.rows).toEqual([
      ["2026-02-01", "10.5", "Open"],
      ["2026-02-02", "-7", "Closed", "hi"],
    ]);
    expect(result.truncated).toBe(false);
    expect(result.errors).toEqual([]);
  });

  it("starts at the pasted column and drops cells past the last column", () => {
    const result = parse("a\tb\tc", { startColumnId: "status" });
    expect(result.columnIds).toEqual(["status", "note"]);
    expect(result.droppedCells).toBe(1);
  });

  it("treats a clipboard header row as data (E-85, T-CR-12)", () => {
    const result = parse("Date\tAmount\n01/02/2026\t1");
    expect(result.rows).toHaveLength(2);
    expect(result.errors.map((e) => e.code)).toEqual(["invalid-date", "invalid-number"]);
  });

  it("isGridPaste is true only for TAB or an inner newline", () => {
    expect(isGridPaste("a\tb")).toBe(true);
    expect(isGridPaste("a\nb")).toBe(true);
    expect(isGridPaste("single value\n")).toBe(false);
    expect(isGridPaste("plain")).toBe(false);
  });
});

describe("T-CR-05 paste cap, maxDrafts and one commit", () => {
  const lines = (count: number): string =>
    Array.from({ length: count }, (_, i) => `01/02/2026\t${i}.50\topen\tn${i}`).join("\n");

  it("keeps 500 rows of a 501-row paste and sets truncated (E-84)", () => {
    const result = parse(lines(501));
    expect(result.rows).toHaveLength(500);
    expect(result.truncated).toBe(true);
    expect(parse(lines(500)).truncated).toBe(false);
  });

  it("refuses text over 1 MB with a reason and no rows", () => {
    const big = parse(`a\t${"x".repeat(1_048_577)}`);
    expect(big.rows).toEqual([]);
    expect(big.errors).toHaveLength(1);
    expect(big.errors[0]?.code).toBe("too-large");
    expect(big.errors[0]?.message).toContain("too large");
    // 1 MiB of multi-byte characters is refused by byte length even though it has fewer UTF-16 units.
    const wide = parse(`\u20ac`.repeat(400_000));
    expect(wide.errors[0]?.code).toBe("too-large");
    expect(parse("x".repeat(1_048_576)).errors.map((e) => e.code)).not.toContain("too-large");
  });

  it("caps text cells at 200 characters", () => {
    const result = parse(`01/02/2026\t1\topen\t${"n".repeat(300)}`);
    expect(result.rows[0]?.[3]).toHaveLength(200);
  });

  it("never takes the store above maxDrafts and commits once", () => {
    const store = createDraftStore({ maxDrafts: 500 });
    const first = store.add();
    if (!first.ok) throw new Error("add failed");
    let notifications = 0;
    store.subscribe(() => (notifications += 1));
    const outcome = store.applyPaste(parse(lines(500)), { startDraftId: first.value });
    expect(notifications).toBe(1);
    expect(outcome.applied).toBe(500);
    expect(outcome.truncated).toBe(false);
    expect(store.list()).toHaveLength(500);

    // 20 more rows pasted onto the last draft: only the first overwrites, the rest overflow.
    const last = store.getRowIds()[499] as string;
    const overflow = store.applyPaste(parse(lines(20)), { startDraftId: last });
    expect(overflow.applied).toBe(1);
    expect(overflow.truncated).toBe(true);
    expect(store.list()).toHaveLength(500);
    expect(notifications).toBe(2);
  });

  it("is truncated when 501 pasted rows land in a 500-draft limit", () => {
    const store = createDraftStore({ maxDrafts: 100 });
    const first = store.add();
    if (!first.ok) throw new Error("add failed");
    const outcome = store.applyPaste(parse(lines(250)), { startDraftId: first.value });
    expect(outcome.applied).toBe(100);
    expect(outcome.truncated).toBe(true);
    expect(store.getRowIds()).toHaveLength(100);
  });
});

describe("T-CR-05 where there is no TextEncoder, as in some test environments", () => {
  it("a small text is read all the same: its size is no question", () => {
    vi.stubGlobal("TextEncoder", undefined);
    try {
      const columns: PasteColumn[] = [{ id: "name", kind: "text" }];
      const result = parsePasteGrid("Rent\nRates", {
        columns,
        startColumnId: "name",
        locale: "en-GB",
      });
      expect(result.errors).toEqual([]);
      expect(result.rows).toEqual([["Rent"], ["Rates"]]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("T-CR-06 locale numbers and dates", () => {
  it("parses 1.234,50 in de-DE and flags it invalid in en-GB (E-86)", () => {
    expect(normaliseNumber("1.234,50", "de-DE")).toEqual({ ok: true, value: "1234.50" });
    expect(normaliseNumber("1.234,50", "en-GB")).toEqual({ ok: false, code: "invalid-number" });
    expect(normaliseNumber("1,234.50", "en-GB")).toEqual({ ok: true, value: "1234.50" });
    expect(normaliseNumber("1\u202f234,50", "fr-FR")).toEqual({ ok: true, value: "1234.50" });
    expect(normaliseNumber("1 234,50", "fr-FR")).toEqual({ ok: true, value: "1234.50" });
    expect(normaliseNumber("12.5", "de-DE")).toEqual({ ok: false, code: "invalid-number" });
  });

  it("reads negatives as (n), a leading - and U+2212", () => {
    for (const text of [
      "(1,234.50)",
      "-1,234.50",
      "\u22121,234.50",
      "-\u00a31,234.50",
      "(-1,234.50)",
    ]) {
      expect(normaliseNumber(text, "en-GB"), text).toEqual({ ok: true, value: "-1234.50" });
    }
    expect(normaliseNumber("+5", "en-GB")).toEqual({ ok: true, value: "5" });
    expect(normaliseNumber("\u00a31,000", "en-GB")).toEqual({ ok: true, value: "1000" });
  });

  it("rejects malformed numbers", () => {
    for (const text of [
      "abc",
      "1e5",
      "1,23,4",
      "1..2",
      "--5",
      "(5",
      "-",
      "1,2345",
      "12.345678901234",
    ]) {
      expect(normaliseNumber(text, "en-GB"), text).toEqual({ ok: false, code: "invalid-number" });
    }
  });

  it("parses 03/04/2026 by the locale date order (E-87)", () => {
    expect(normaliseDate("03/04/2026", "en-GB")).toEqual({ ok: true, value: "2026-04-03" });
    expect(normaliseDate("03/04/2026", "en-US")).toEqual({ ok: true, value: "2026-03-04" });
  });

  it("accepts dd/mm/yyyy, dd.mm.yyyy, dd-mm-yyyy and ISO", () => {
    for (const text of ["3/4/2026", "03.04.2026", "03-04-2026", "2026-04-03", "2026/4/3"]) {
      expect(normaliseDate(text, "en-GB"), text).toEqual({ ok: true, value: "2026-04-03" });
    }
    expect(normaliseDate("03.04.2026", "en-US")).toEqual({ ok: true, value: "2026-04-03" });
  });

  it("rejects impossible dates and accepts leap days", () => {
    for (const text of [
      "31/02/2026",
      "29/02/2026",
      "00/01/2026",
      "1/13/2026x",
      "26-04-03",
      "tomorrow",
    ]) {
      expect(normaliseDate(text, "en-GB"), text).toEqual({ ok: false, code: "invalid-date" });
    }
    expect(normaliseDate("29/02/2028", "en-GB")).toEqual({ ok: true, value: "2028-02-29" });
  });

  it("falls back to en-GB conventions for an invalid locale instead of throwing", () => {
    expect(normaliseNumber("1,234.50", "not a locale!!")).toEqual({ ok: true, value: "1234.50" });
  });
});

describe("T-CR-07 unknown options and skipped columns", () => {
  it("turns an unknown option into null plus a per-cell error (E-88)", () => {
    const result = parse("01/02/2026\t1\tbogus\nbad\t2\tOPEN");
    expect(result.rows[0]).toEqual(["2026-02-01", "1", null]);
    expect(result.errors).toEqual([
      expect.objectContaining({
        code: "unknown-option",
        row: 0,
        columnId: "status",
        value: "bogus",
      }),
      expect.objectContaining({ code: "invalid-date", row: 1, columnId: "date", value: "bad" }),
    ]);
    expect(result.errors[0]?.message).toBe('"bogus" is not one of the available options');
  });

  it("skips non-creatable columns and maps onto the next creatable one (E-89)", () => {
    const result = parse("01/02/2026\t5\topen", { startColumnId: "side" });
    expect(result.skippedColumns).toEqual(["side"]);
    expect(result.columnIds).toEqual(["date", "amount", "status"]);
    expect(result.rows).toEqual([["2026-02-01", "5", "Open"]]);
  });

  it("reports a non-creatable column in the middle of the span", () => {
    const wide: PasteColumn[] = [
      { id: "a", kind: "text" },
      { id: "fixed", kind: "text", creatable: false },
      { id: "b", kind: "text" },
      { id: "hidden", kind: "text", visible: false },
      { id: "c", kind: "text" },
    ];
    const result = parsePasteGrid("1\t2\t3", {
      columns: wide,
      startColumnId: "a",
      locale: "en-GB",
    });
    expect(result.columnIds).toEqual(["a", "b", "c"]);
    expect(result.skippedColumns).toEqual(["fixed"]);
    expect(result.rows).toEqual([["1", "2", "3"]]);
    const short = parsePasteGrid("1\t2", { columns: wide, startColumnId: "a", locale: "en-GB" });
    expect(short.skippedColumns).toEqual(["fixed"]);
    const one = parsePasteGrid("1", { columns: wide, startColumnId: "a", locale: "en-GB" });
    expect(one.skippedColumns).toEqual([]);
  });

  it("keeps unknown-option paste errors on the draft until the field is edited", () => {
    const store = createDraftStore();
    const id = store.add();
    if (!id.ok) throw new Error("add failed");
    store.applyPaste(parse("01/02/2026\t1\tbogus"), { startDraftId: id.value });
    expect(store.getErrors(id.value)).toEqual({
      status: '"bogus" is not one of the available options',
    });
    store.setField(id.value, "status", "Open");
    expect(store.getErrors(id.value)).toEqual({});
  });

  it("returns errors, not throws, for a missing start column or no creatable columns", () => {
    expect(parse("a", { startColumnId: "nope" }).errors[0]?.code).toBe("unknown-start-column");
    expect(
      parse("a", { columns: [{ id: "x", kind: "text", creatable: false }], startColumnId: "x" })
        .errors[0]?.code,
    ).toBe("no-creatable-columns");
  });
});

describe("T-ED-19 clearing money gives null", () => {
  it("normalises an empty or blank money cell to null (E-77)", () => {
    expect(normaliseNumber("", "en-GB")).toEqual({ ok: true, value: null });
    expect(normaliseNumber("   ", "en-GB")).toEqual({ ok: true, value: null });
    expect(normaliseCell({ kind: "money" }, "", { locale: "en-GB" })).toEqual({
      ok: true,
      value: null,
    });
  });

  it("a pasted empty money cell clears the draft field to null", () => {
    const store = createDraftStore();
    const id = store.add({ amount: "5.00" });
    if (!id.ok) throw new Error("add failed");
    store.applyPaste(parse("01/02/2026\t\topen"), { startDraftId: id.value });
    expect(store.get(id.value)).toMatchObject({ date: "2026-02-01", amount: null, status: "Open" });
  });
});

describe("T-ED-28 exact decimals to 10 dp and timezone-free dates", () => {
  it("keeps 10 decimal places exactly and refuses 11", () => {
    expect(normaliseNumber("0.1234567891", "en-GB")).toEqual({ ok: true, value: "0.1234567891" });
    expect(normaliseNumber("12345678901234567890.1234567891", "en-GB")).toEqual({
      ok: true,
      value: "12345678901234567890.1234567891",
    });
    expect(normaliseNumber("0.12345678912", "en-GB")).toEqual({
      ok: false,
      code: "invalid-number",
    });
    expect(normaliseNumber("0.1 + 0.2", "en-GB").ok).toBe(false);
    expect(normaliseNumber("9007199254740993", "en-GB")).toEqual({
      ok: true,
      value: "9007199254740993",
    });
  });

  it("preserves typed scale and normalises zeros and negative zero", () => {
    expect(normaliseNumber("007.50", "en-GB")).toEqual({ ok: true, value: "7.50" });
    expect(normaliseNumber("-0.00", "en-GB")).toEqual({ ok: true, value: "0.00" });
    expect(normaliseNumber(".5", "en-GB")).toEqual({ ok: true, value: "0.5" });
    expect(normaliseNumber("5.", "en-GB")).toEqual({ ok: true, value: "5" });
  });

  it("yields the same date-only string under any TZ (no Date round trip)", () => {
    try {
      for (const tz of ["UTC", "Pacific/Kiritimati", "America/Los_Angeles", "Europe/London"]) {
        vi.stubEnv("TZ", tz);
        expect(normaliseDate("01/01/2026", "en-GB")).toEqual({ ok: true, value: "2026-01-01" });
        expect(normaliseDate("31/12/2026", "en-GB")).toEqual({ ok: true, value: "2026-12-31" });
        expect(normaliseDate("2026-03-29", "en-GB")).toEqual({ ok: true, value: "2026-03-29" });
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("caps text without splitting a surrogate pair", () => {
    const text = `${"a".repeat(199)}\u{1f600}tail`;
    const result = normaliseText(text, 200);
    expect(result).toEqual({ ok: true, value: "a".repeat(199) });
    expect(normaliseText("  ", 200)).toEqual({ ok: true, value: null });
  });

  it("refuses a non-text cell longer than the cap instead of parsing it", () => {
    expect(normaliseCell({ kind: "money" }, "1".repeat(201), { maxCellChars: 200 })).toEqual({
      ok: false,
      code: "too-long",
    });
  });
});

describe("T-EX-01 what the grid copied is pasted back unchanged", () => {
  const columns = [
    { id: "note", kind: "text" as const },
    { id: "amount", kind: "money" as const },
    { id: "booked", kind: "date" as const },
    { id: "status", kind: "select" as const, options: ["To do", "Done"] },
  ];
  const back = (text: string, locale = "en-GB", copied = false) =>
    parsePasteGrid(text, { columns, startColumnId: "note", locale, copied });

  it("reads quoted cells and takes the formula guard off again", () => {
    const text = [
      `'=1+1\t-1234.50\t2026-04-03\tTo do`,
      `"a\tb"\t0.10\t2026-04-04\tDone`,
      `"say ""x""\r\nand y"\t5\t2026-04-05\tDone`,
      `''-5\t1\t2026-04-05\tDone`,
    ].join("\r\n");
    const { rows, errors } = back(text, "en-GB", true);
    expect(errors).toEqual([]);
    expect(rows).toEqual([
      ["=1+1", "-1234.50", "2026-04-03", "To do"],
      ["a\tb", "0.10", "2026-04-04", "Done"],
      ['say "x"\r\nand y', "5", "2026-04-05", "Done"],
      ["'-5", "1", "2026-04-05", "Done"],
    ]);
  });

  it("keeps the quotes that a sheet did not add, and cells with an open one", () => {
    expect(back('"a" b\t1\r\n"c"\t2\r\n"d\t3').rows).toEqual([
      ['"a" b', "1"],
      ['"c"', "2"],
      ['"d', "3"],
    ]);
  });

  it("does not take the point of a copied amount for a thousands separator", () => {
    const text = "x\t1.234";
    expect(back(text, "de-DE").rows).toEqual([["x", "1234"]]);
    expect(back(text, "de-DE", true).rows).toEqual([["x", "1.234"]]);
  });

  it("reads a megabyte of quotes in no time", () => {
    const start = performance.now();
    for (const cell of ['"a\t', '"\t', '""\t', '"""x\t', '"a""\t']) {
      for (const copied of [true, false]) {
        back(cell.repeat(Math.floor(1_000_000 / cell.length)), "en-GB", copied);
      }
    }
    expect(performance.now() - start).toBeLessThan(5_000);
  });
});
