/** Fourth review of P8-c: reproductions. Those that fail are open findings. */
import { describe, expect, it } from "vitest";
import { deferredLive } from "../live/deferred-live";
import { open, VISIBLE, type Item } from "./soak.harness";

type G = Awaited<ReturnType<typeof open>>;
const ids = (g: G): string[] =>
  g.grid.getSnapshot().rows.map((r) => (r.kind === "placeholder" ? `(${r.state})` : r.rowId));

/**
 * R4-1. `completePage` asks for the page again when the count changed. The new page is not checked for
 * being cut short: when the list ends in it there is no `nextCursor`, and "the rest" is asked for
 * without a cursor, which is the start of the list.
 */
describe("R4-1 cursor, capped page: the last row goes between the two parts", () => {
  const lastRowGoes = async (n: number, k: number, deferred: boolean): Promise<G> => {
    const g = await open(
      Array.from({ length: n }, (): Partial<Item> => ({})),
      { cap: 13, pagination: "cursor" },
      deferred ? { live: deferredLive() } : {},
    );
    const at = n - VISIBLE - 2;
    for (let i = 0; i <= at; i += 5) await g.scroll(i);
    await g.scroll(at);
    const sent = g.log.length;
    g.grid.refresh();
    let done = false;
    await g.clock.run(6_000, () => {
      if (done || g.log.length !== sent + k) return;
      done = true;
      g.server.rows = g.server.rows.slice(0, n - 1);
    });
    expect(done).toBe(true);
    return g;
  };
  it("without the option: the first rows do not show again after the last one", async () => {
    const g = await lastRowGoes(54, 5, false);
    expect(g.server.rows).toHaveLength(53);
    expect(ids(g).slice(-5)).toEqual(["r48", "r49", "r50", "r51", "r52"]);
    expect(g.problems()).toEqual([]);
    g.grid.destroy();
  });
  it("deferred: no row loads for ever", async () => {
    const g = await lastRowGoes(74, 7, true);
    expect(ids(g).filter((id) => id === "(loading)")).toEqual([]);
    expect(g.problems()).toEqual([]);
    g.grid.destroy();
  });
});
