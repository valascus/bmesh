/** T-ED-33: what the second review of the held rows found (2026-12-23), against `held-rows.harness.ts`. */
import { describe, expect, it } from "vitest";
import { mountHeld, onlyOpen, type Mounted } from "./held-rows.harness";
import { internalOf } from "../internal-api";

const small = { rows: 70, block: 5, shown: 6 } as const;
/** Rows next to each other on screen that are not neighbours in the list of the server. `held`: may be anywhere. */
const gaps = (h: Mounted, held: string): string[] => {
  const list = h.server.list().flatMap(({ id }) => (id === held ? [] : [id]));
  const rows = h.screen().filter((id) => id !== held);
  return rows.slice(1).flatMap((id, i) => {
    const before = rows[i]!;
    const isSure = id !== "-" && before !== "-";
    return isSure && list[list.indexOf(id) - 1] !== before ? [`${before}, ${id}`] : [];
  });
};
const answerAll = async (h: Mounted): Promise<void> => {
  while (h.server.asks.length > 0) {
    h.server.asks[0]!.answer();
    await h.settle();
  }
};

describe("held rows, second review", () => {
  it("T-ED-33 (R01) a save that ends while rows load: no row is missing where the new rows meet the old ones (without live patches)", async () => {
    const h = await mountHeld(small);
    await h.save("k1", "rank", "40.5", true);
    h.server.state.isSlow = true;
    await h.scroll(6); // rows 10 to 14 are needed: one request, for 5 to 14
    expect(h.server.asks).toHaveLength(1);
    h.saves.get("k1")!.ok(); // the server has moved the row before it reads the page
    await h.settle();
    await answerAll(h);
    await h.scroll(0);
    // What is not known is a place that loads.
    expect(gaps(h, "k1")).toEqual([]);
  });

  it("T-ED-33 (R02) after a stop and a start the first row on screen keeps its place, and the list its first row (live patches)", async () => {
    const h = await mountHeld({ ...small, live: true });
    for (const row of [8, 14, 20, 14, 8, 0]) await h.scroll(row);
    await h.save("k2", "rank", "60.5");
    await h.scroll(12);
    expect(h.screen()[0]).toBe("k12");
    h.api.stop();
    await h.settle();
    h.api.start();
    await h.settle();
    expect.soft(h.screen()[0]).toBe("k12");
    // Nothing above has gone from the start of the list but the saved row.
    expect(internalOf(h.api)._displayRows().rowAt(0)).toMatchObject({ rowId: "k0" });
  });

  it("T-ED-33 (R02) a row above that went while the grid was stopped: the list keeps its first row, and what is not sure loads (live patches)", async () => {
    const h = await mountHeld({ ...small, live: true });
    for (const row of [8, 14, 20, 14, 8, 0]) await h.scroll(row);
    await h.scroll(12);
    h.api.stop();
    await h.settle();
    h.server.change("k3", null); // nobody hears of it
    h.api.start();
    await h.settle();
    expect(internalOf(h.api)._displayRows().rowAt(0)).toMatchObject({ rowId: "k0" });
    const ids = Array.from(
      { length: 16 },
      (_, i) => internalOf(h.api)._displayRows().rowAt(i)?.rowId ?? "-",
    );
    const all = h.server.list().map(({ id }) => id);
    const missing = ids.filter((id, i) => {
      const before = ids[i - 1];
      const isSure = i > 0 && all.includes(id) && all.includes(before!);
      return isSure && all[all.indexOf(id) - 1] !== before;
    });
    // k3 is still there, in rows that were read before: no other row may be missing beside it.
    expect(missing).toEqual([]);
    h.server.state.isSlow = false;
    await h.scroll(0);
    expect(h.screen()).toEqual(h.wanted());
  });

  it("T-ED-33 (R03) a row with an open editor stays a row when it is the last one before the rows that are read again (without live patches)", async () => {
    const h = await mountHeld(small);
    for (const row of [8, 14, 20]) await h.scroll(row);
    await h.scroll(5);
    await h.save("k7", "rank", "60.5");
    await h.scroll(20);
    h.open("k24", "note", "typed");
    h.events.length = 0;
    await h.scroll(26); // rows 30 and on are needed; 25 to 34 are read as one state
    expect.soft(h.api.getRow("k24")).toBeDefined();
    // The keyboard does not leave the editor, and nobody says that the row went.
    expect.soft(h.events.filter((event) => event.startsWith("focus-moved"))).toEqual([]);
    expect(h.events.filter((event) => event.includes("went to its place"))).toEqual([]);
  });

  it("T-ED-33 (R05) an editor that is opened in a held row while rows load keeps its row (without live patches)", async () => {
    const h = await mountHeld(small);
    await h.save("k5", "rank", "60.5");
    h.server.state.isSlow = true;
    await h.scroll(5); // row 10 is needed; the rows of before are on screen until it is here
    expect(h.server.asks.length).toBeGreaterThan(0);
    expect(h.screen()).toContain("k5");
    expect(h.open("k5", "note", "typed")).toBe(true);
    h.events.length = 0;
    await answerAll(h);
    // "A row that is being edited or saved does not go" (ADR-0025).
    expect.soft(h.screen()).toContain("k5");
    expect(h.events.filter((event) => event.startsWith("focus-moved"))).toEqual([]);
  });

  it("T-ED-33 (R04) a saved row that comes back into the list above the screen: the first row on screen keeps its place (live patches)", async () => {
    const h = await mountHeld({ ...small, live: true });
    await h.save("k3", "state", "done");
    await h.save("k3", "state", "open", true); // it goes back in, and the server takes its time
    h.api.setFilter(onlyOpen);
    await h.settle();
    await h.scroll(6);
    const [first] = h.screen();
    h.saves.get("k3")!.ok();
    await h.settle();
    expect(h.screen()[0]).toBe(first);
  });

  it("T-ED-33 (R06) the last row on screen is held and the server has it first: a refresh still reads the list (live patches)", async () => {
    const h = await mountHeld({ rows: 4, block: 5, shown: 6, live: true });
    await h.save("k3", "rank", "-1");
    h.server.change("k900", { rank: "1.5" }); // another row changes its place: k3 is drawn apart
    await h.settle();
    expect(h.screen()).toEqual(["k0", "k1", "k900", "k2", "k3"]);
    h.server.log.length = 0;
    h.api.refresh();
    await h.settle();
    expect(h.server.log.length).toBeGreaterThan(0);
    expect(h.screen()).toEqual(h.wanted());
  });
});
