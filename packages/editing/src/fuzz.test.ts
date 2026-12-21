import { describe, expect, it } from "vitest";
import { createDraftStore } from "./draft-store";
import { parsePasteGrid } from "./paste";
import type { PasteColumn } from "./types";

/** mulberry32: a small seeded PRNG, so a failure reproduces from the logged seed. */
const prng = (seed: number): (() => number) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const ALPHABET = [
  "0",
  "1",
  "2",
  "9",
  ".",
  ",",
  "-",
  "\u2212",
  "(",
  ")",
  "/",
  " ",
  "\t",
  "\t",
  "\n",
  "\r",
  "\r\n",
  "a",
  "Z",
  "open",
  "OPEN",
  "\u00a0",
  "\u202f",
  "'",
  "\u2019",
  "\u00a3",
  "$",
  "e",
  "+",
  "\u{1f600}",
  "\ud800",
  "\u0000",
  "\u20ac",
  "2026-02-30",
  "31/12/2026",
  "(1,234.50)",
  "1.234,50",
];
const LOCALES = [
  "en-GB",
  "en-US",
  "de-DE",
  "fr-FR",
  "de-CH",
  "ja-JP",
  "ar-EG",
  "xx",
  "",
  "not a locale",
  "en-GB-u-nu-arab",
];
const KINDS = ["text", "money", "number", "date", "select"] as const;

describe("parsePasteGrid fuzz (seeded)", () => {
  it("never throws and keeps its invariants over random clipboards", () => {
    const seed = 20261221;
    const random = prng(seed);
    const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)] as T;
    for (let run = 0; run < 3000; run += 1) {
      const columns: PasteColumn[] = Array.from(
        { length: 1 + Math.floor(random() * 8) },
        (_, i) => ({
          id: `c${i}`,
          kind: pick(KINDS),
          options: ["Open", "Closed", "Matched"],
          ...(random() < 0.2 ? { creatable: false } : {}),
          ...(random() < 0.1 ? { visible: false } : {}),
        }),
      );
      const length = Math.floor(random() * 400);
      let text = "";
      for (let i = 0; i < length; i += 1) text += pick(ALPHABET);
      const maxRows = 1 + Math.floor(random() * 6);
      const maxCellChars = Math.floor(random() * 30);
      const locale = pick(LOCALES);
      const startColumnId =
        random() < 0.1 ? "missing" : `c${Math.floor(random() * columns.length)}`;
      let result: ReturnType<typeof parsePasteGrid> | undefined;
      expect(() => {
        result = parsePasteGrid(text, { columns, startColumnId, locale, maxRows, maxCellChars });
      }, `seed ${seed} run ${run}`).not.toThrow();
      if (!result) continue;
      expect(result.rows.length).toBeLessThanOrEqual(maxRows);
      for (const row of result.rows) {
        expect(row.length).toBeLessThanOrEqual(result.columnIds.length);
        for (const cell of row) expect(cell === null || typeof cell === "string").toBe(true);
      }
      for (const error of result.errors) expect(error.message.length).toBeGreaterThan(0);
      const store = createDraftStore({ maxDrafts: 5 });
      const first = store.add();
      if (first.ok)
        expect(() =>
          store.applyPaste(result as never, { startDraftId: first.value }),
        ).not.toThrow();
      expect(store.list().length).toBeLessThanOrEqual(5);
    }
  });

  it("survives non-string text and malformed contexts", () => {
    for (const text of [undefined, null, 5, {}, []] as unknown[]) {
      const result = parsePasteGrid(text as string, {
        columns: [{ id: "a", kind: "text" }],
        startColumnId: "a",
        locale: "en-GB",
      });
      expect(result.rows).toEqual([]);
      expect(result.errors[0]?.code).toBe("invalid-input");
    }
    expect(() =>
      parsePasteGrid("a\tb", {
        columns: undefined,
        startColumnId: "a",
        locale: undefined,
      } as never),
    ).not.toThrow();
    expect(() =>
      parsePasteGrid("a", { columns: [null], startColumnId: "a", locale: "en" } as never),
    ).not.toThrow();
  });
});
