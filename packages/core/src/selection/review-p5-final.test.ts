/** Reproductions of the last review of P5. Each test states what should happen; it fails today. */
import { describe, expect, it } from "vitest";
import type { Adapter } from "../adapter/adapter";
import { createGrid } from "../grid/create-grid";
import { materialiseSelection } from "./materialise";
import { cancelRange, selectRange, type RangeResult } from "./range-resolver";
import { ids, makeRows, setup, type Row } from "./selection-server.harness";
import { scopedSelection } from "./selection-store";

type Server = ReturnType<typeof setup>;
const deleteRow = (t: Server, id: string, announce = true): void => {
  const index = t.rows().findIndex((r) => r.id === id);
  const row = t.rows()[index]!;
  t.set(t.rows().filter((r) => r.id !== id));
  if (announce) t.patch({ kind: "row-delete", rowId: id, row, index });
};
/** Runs `f` once, right after the first answer to an auxiliary request of kind `op`. */
const afterFirst =
  (op: string, size: number, f: () => void) =>
  (a: Adapter<Row>): Adapter<Row> => {
    let seen = false;
    const once = <T>(answer: T): T => {
      if (!seen) {
        seen = true;
        f();
      }
      return answer;
    };
    return {
      ...a,
      capabilities: { ...a.capabilities, maxPageSize: size },
      getRows: async (q, ctx) => {
        const answer = await a.getRows(q, ctx);
        return ctx?.reason?.kind === "aux" && ctx.reason.op === op ? once(answer) : answer;
      },
      getRowIds: async (r) => {
        const answer = await a.getRowIds!(r);
        return op === "resolve-range" ? once(answer) : answer;
      },
    };
  };
const picks = Array.from({ length: 10 }, (_, i) => `r${i}`);

describe("materialiseSelection in pages", () => {
  for (const announce of [true, false]) {
    it(`a row deleted between two pages takes no other ticked row with it (announced: ${announce})`, async () => {
      const t: Server = setup(
        {},
        afterFirst("materialise", 5, () => deleteRow(t, "r1", announce)),
      );
      await t.drain();
      t.grid.selectRows(picks);
      const pruned: string[] = [];
      t.grid.events.selectionPruned.subscribe((e) => pruned.push(...e.ids));
      const pending = materialiseSelection(t.grid, { limit: 100 });
      await t.drain();
      const result = await pending;
      if (result.status !== "ready") throw new Error(JSON.stringify(result));
      const left = picks.filter((id) => id !== "r1");
      expect({
        rows: result.rows.map((r) => r.id).filter((id) => id !== "r1"),
        ticked: ids(t.grid).filter((id) => id !== "r1"),
        pruned: pruned.filter((id) => id !== "r1"),
      }).toEqual({ rows: left, ticked: left, pruned: [] });
    });
  }

  it("a row inserted between two pages of a select-all makes no row come twice", async () => {
    const t: Server = setup(
      {},
      afterFirst("materialise", 5, () => t.set([{ ...t.rows()[0]!, id: "new" }, ...t.rows()])),
      makeRows(10),
    );
    await t.drain();
    t.grid.selectAllMatching();
    const pending = materialiseSelection(t.grid, { limit: 100 });
    await t.drain();
    const result = await pending;
    if (result.status !== "ready") throw new Error(JSON.stringify(result));
    const got = result.rows.map((r) => r.id);
    expect(got.length).toBe(new Set(got).size);
  });
});

const far = async (t: Server, index: number): Promise<void> => {
  t.scheduler.advance(500);
  t.grid.setViewport({ scrollTop: index * t.grid.getSnapshot().viewport.rowHeight });
  await t.drain();
};

describe("ranges", () => {
  it("a deletion of a row on display does not explain a row that is missing in a gap", async () => {
    let late = (): void => {};
    let pages = 0;
    const t: Server = setup(
      { prefetchRows: 0 },
      (a) => ({
        ...a,
        capabilities: { ...a.capabilities, maxPageSize: 300 },
        getRowIds: async (r) => {
          const answer = await a.getRowIds!(r);
          pages += 1;
          if (pages === 1) {
            deleteRow(t, "r50"); // in the gap, announced: the range is read again
            deleteRow(t, "r804"); // on display, announced
          }
          if (pages === 4) {
            // Between two pages of the second read; its patch comes after the answer.
            const row = t.rows().find((x) => x.id === "r150")!;
            const index = t.rows().indexOf(row);
            deleteRow(t, "r150", false);
            late = () => t.patch({ kind: "row-delete", rowId: "r150", row, index });
          }
          return answer;
        },
      }),
      makeRows(2000),
    );
    await t.drain();
    t.grid.selectRows(["r3"]);
    await far(t, 800);
    const pending = selectRange(t.grid, "r805");
    await t.drain();
    late();
    await t.drain();
    const result: RangeResult = await pending;
    const got = new Set(ids(t.grid));
    const covered = t
      .rows()
      .map((r) => r.id)
      .filter((id) => Number(id.slice(1)) >= 3 && Number(id.slice(1)) <= 805);
    const missing = covered.filter((id) => !got.has(id));
    // Every row that is still there, or a refusal: never a selection with a hole.
    expect(result.status === "ok" ? missing : []).toEqual([]);
  });

  it("a range cut by the limit takes no row that came unannounced", async () => {
    let come = true;
    const t: Server = setup(
      { prefetchRows: 0 },
      (a) => ({
        ...a,
        getRowIds: (r) => {
          const [first] = t.rows();
          if (come)
            t.set([...t.rows().slice(0, 100), { ...first!, id: "new" }, ...t.rows().slice(100)]);
          come = false;
          return a.getRowIds!(r);
        },
      }),
      makeRows(2000),
    );
    await t.drain();
    t.grid.selectRows(["r3"]);
    await far(t, 800);
    const pending = selectRange(t.grid, "r805", { limit: 200 });
    await t.drain();
    await pending;
    expect(ids(t.grid)).not.toContain("new");
  });

  it("a range that was given up selects nothing, however late", async () => {
    const wrong: number[] = [];
    for (let n = 0; n < 60; n += 1) {
      const t: Server = setup({ prefetchRows: 0 }, undefined, makeRows(2000));
      await t.drain();
      t.grid.selectRows(["r3"]);
      await far(t, 800);
      t.hold("resolve-range");
      const pending = selectRange(t.grid, "r805");
      await t.drain();
      t.release("resolve-range");
      for (let i = 0; i < n; i += 1) await Promise.resolve();
      if (t.grid.getSnapshot().rangeResolving !== true) break;
      cancelRange(t.grid);
      await t.drain();
      await pending;
      if (ids(t.grid).length !== 1) wrong.push(n);
    }
    expect(wrong).toEqual([]);
  });

  it("an export of the selection waits for the range, or refuses", async () => {
    const sent: unknown[] = [];
    const t: Server = setup(
      { prefetchRows: 0 },
      (a) => ({
        ...a,
        exportRows: async (r, ctx) => {
          sent.push(r.selection);
          return a.exportRows!(r, ctx);
        },
      }),
      makeRows(2000),
    );
    await t.drain();
    t.grid.selectRows(["r3"]);
    await far(t, 800);
    t.hold("resolve-range");
    const pending = selectRange(t.grid, "r805");
    await t.drain();
    const exported = t.grid.exportData({ format: "csv", scope: "selection" });
    const read = materialiseSelection(t.grid, { limit: 5000 });
    await t.drain();
    t.release("resolve-range");
    await t.drain();
    await pending;
    const [file, rows] = [await exported, await read];
    expect({
      exportedBeforeTheRange:
        file.ok && JSON.stringify(sent[0]) === '{"kind":"explicit","rowIds":["r3"]}',
      read: rows.status === "ready" ? rows.rows.length : rows.status,
      selected: ids(t.grid).length,
    }).toEqual({ exportedBeforeTheRange: false, read: "error", selected: 803 });
  });
});

describe("a saved select-all", () => {
  it("does not come back over the rows of another dataset", async () => {
    const one = setup({}, undefined, makeRows(10));
    await one.drain();
    one.grid.selectAllMatching();
    const saved = one.grid.getState();
    const two = setup({}, undefined, makeRows(400).slice(300));
    await two.drain();
    const applied = two.grid.applyState(saved);
    await two.drain();
    expect({ ok: applied.ok, count: two.grid.getSelectionCount().value }).toEqual({
      ok: applied.ok,
      count: 0,
    });
  });
});
void createGrid;
void scopedSelection;
