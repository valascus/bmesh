/**
 * PF-PASTE (master plan §11 P12): paste 500 rows x 10 columns into drafts in one commit, <= 50 ms of
 * scripting. Run with `bun run bench` (vitest bench, node). Measures `parsePasteGrid` plus
 * `createDraftStore().applyPaste` on a store that already holds 500 drafts (the overwrite path).
 */
import { describe } from "vitest";
import { bench } from "../../../scripts/bench";
import { createDraftStore, parsePasteGrid } from "../src/index";
import type { PasteColumn } from "../src/index";

const columns: readonly PasteColumn[] = [
  { id: "date", kind: "date" },
  { id: "valueDate", kind: "date" },
  { id: "amount", kind: "money" },
  { id: "fee", kind: "number" },
  { id: "status", kind: "select", options: ["Open", "Matched", "Closed"] },
  { id: "side", kind: "select", options: ["Left", "Right"] },
  { id: "reference", kind: "text" },
  { id: "counterparty", kind: "text" },
  { id: "description", kind: "text" },
  { id: "journal", kind: "text" },
];

const line = (i: number): string =>
  [
    "03/04/2026",
    "2026-04-04",
    i % 3 === 0 ? `(${i},234.50)` : `${i},234.5678901234`.slice(0, 14),
    `-${i}.25`,
    ["open", "MATCHED", "Closed"][i % 3],
    i % 2 ? "left" : "Right",
    `REF-${i}`,
    `Counterparty ${i}`,
    `A description of item ${i} `.repeat(3),
    `J${i % 40}`,
  ].join("\t");

const clipboard = Array.from({ length: 500 }, (_, i) => line(i)).join("\r\n") + "\r\n";

const seeded = () => {
  const store = createDraftStore({ maxDrafts: 500 });
  let first = "";
  for (let i = 0; i < 500; i += 1) {
    const added = store.add();
    if (added.ok && i === 0) first = added.value;
  }
  return { store, first };
};

describe("PF-PASTE 500 rows x 10 columns", () => {
  bench("parsePasteGrid", () => {
    parsePasteGrid(clipboard, { columns, startColumnId: "date", locale: "en-GB" });
  });

  const { store, first } = seeded();
  const parsed = parsePasteGrid(clipboard, { columns, startColumnId: "date", locale: "en-GB" });
  bench("applyPaste over 500 existing drafts", () => {
    store.applyPaste(parsed, { startDraftId: first });
  });

  bench("parse + applyPaste into an empty store (creates 500 drafts)", () => {
    const fresh = createDraftStore({ maxDrafts: 500 });
    const start = fresh.add();
    if (!start.ok) return;
    fresh.applyPaste(
      parsePasteGrid(clipboard, { columns, startColumnId: "date", locale: "en-GB" }),
      {
        startDraftId: start.value,
      },
    );
  });
});
