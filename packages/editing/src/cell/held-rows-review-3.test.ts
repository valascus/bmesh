/** T-ED-33: what the third review of the held rows found (2026-12-23), against `held-rows.harness.ts`. */
import { describe, expect, it } from "vitest";
import { mountHeld, type Mounted } from "./held-rows.harness";
import { internalOf } from "../internal-api";

const answerAll = async (h: Mounted): Promise<void> => {
  while (h.server.asks.length > 0) {
    h.server.asks[0]!.answer();
    await h.settle();
  }
};

describe("held rows, third review", () => {
  for (const isEditor of [true, false]) {
    it(`T-ED-33 (S01) a save ends while the list is read in two requests: the row that is ${isEditor ? "edited" : "saved"} keeps its place (without live patches)`, async () => {
      const h = await mountHeld({ rows: 70, block: 5, shown: 6, maxPageSize: 5 });
      await h.save("k3", "rank", "60.5"); // it is held
      await h.save("k1", "rank", "40.5", true); // on its way
      if (isEditor) expect(h.open("k3", "note", "typed")).toBe(true);
      else await h.save("k3", "note", "typed", true);
      h.server.state.isSlow = true;
      await h.scroll(4); // rows 5 to 9 are needed: they are read with 0 to 4 as one state
      expect(h.server.asks.length).toBeGreaterThan(1);
      h.server.asks[0]!.answer();
      await h.settle();
      h.saves.get("k1")!.ok(); // the pages are from before it and after it: they are read once more
      await h.settle();
      h.events.length = 0;
      await answerAll(h);
      await h.scroll(0);
      await answerAll(h);
      // "A row that is being edited or saved does not go" (ADR-0025, INV-20).
      expect.soft(h.screen()).toContain("k3");
      expect.soft(h.api.getRow("k3")).toBeDefined();
      expect(h.events.filter((event) => event.startsWith("focus-moved"))).toEqual([]);
    });
  }

  it("T-ED-33 (S02) a save ends before the user scrolls back and rows load: the row goes to its real place then (without live patches)", async () => {
    const h = await mountHeld({ rows: 70, block: 5, shown: 6 });
    await h.save("k2", "rank", "60.5", true); // on its way
    h.server.state.isSlow = true;
    await h.scroll(30);
    h.server.asks[0]!.answer();
    await h.settle();
    h.saves.get("k2")!.ok();
    await h.settle();
    await h.scroll(1); // rows 5 and 6 are needed, and nothing is edited or saved any more
    expect(h.server.asks.length).toBeGreaterThan(0);
    await answerAll(h);
    expect(h.screen()).toEqual(h.wanted());
  });

  it("T-ED-33 a walk by cursor that fails on its way: what landed of it is shown with the rest, and no row is missing without a sign", async () => {
    const h = await mountHeld({
      rows: 70,
      block: 5,
      shown: 6,
      pagination: "cursor",
      count: "none",
    });
    for (let row = 0; row <= 24; row += 4) await h.scroll(row);
    await h.save("k22", "rank", "2.5"); // it goes up: every row between comes one place later
    h.server.state.isSlow = true;
    for (let row = 25; row < 40 && h.server.asks.length === 0; row += 1) await h.scroll(row);
    h.server.asks[0]!.answer();
    await h.settle();
    expect(h.server.asks).toHaveLength(1); // the next page of the walk
    h.server.state.isDown = true;
    h.server.asks[0]!.answer();
    await h.settle();
    h.server.state.isDown = false;
    h.server.state.isSlow = false;
    const list = h.server.list().flatMap(({ id }) => (id === "k22" ? [] : [id]));
    const rows = Array.from({ length: 30 }, (_, i) => internalOf(h.api)._displayRows().rowAt(i));
    const ids = rows.flatMap((row) => (row?.kind === "data" && row.rowId === "k22" ? [] : [row]));
    const missing = ids.slice(1).flatMap((row, i) => {
      const before = ids[i];
      if (row?.kind !== "data" || before?.kind !== "data") return []; // it loads, or says that it failed
      return list[list.indexOf(row.rowId) - 1] === before.rowId
        ? []
        : [`${before.rowId}, ${row.rowId}`];
    });
    expect(missing).toEqual([]);
    h.api.retry();
    await h.settle();
    await h.scroll(0);
    for (let row = 0; row <= 20; row += 4) await h.scroll(row);
    expect(h.screen()).toEqual(h.wanted());
  });
});
