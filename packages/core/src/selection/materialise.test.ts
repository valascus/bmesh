/** The rows of a selection for an action: exactly these, or an error (DV-05-43). */
import { describe, expect, it } from "vitest";
import type { Adapter } from "../adapter/adapter";
import type { ExportRequest } from "../adapter/export-request";
import { materialiseSelection } from "./materialise";
import { eq, ids, makeRows, setup, type Row } from "./selection-server.harness";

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
    it(`T-SL-71 a row deleted between two pages takes no other ticked row with it (announced: ${announce})`, async () => {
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

  it("T-SL-72 a row inserted between two pages of a select-all makes no row come twice", async () => {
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

  it("T-SL-72 rows that go and come between the pages are read again once, then it is an error", async () => {
    for (const times of [1, 2]) {
      let n = 0;
      const t: Server = setup(
        {},
        (a) => ({
          ...a,
          capabilities: { ...a.capabilities, maxPageSize: 10 },
          getRows: async (q, ctx) => {
            const answer = await a.getRows(q, ctx);
            // After the first page of each read: one row goes, another one comes. The total is the same.
            if (ctx?.reason?.kind === "aux" && q.range.kind === "offset" && q.range.offset === 0) {
              n += 1;
              if (n <= times) {
                deleteRow(t, `r${n}`);
                const row = { ...t.rows()[0]!, id: `new${n}` };
                t.set([...t.rows(), row]);
                t.patch({ kind: "row-insert", rowId: row.id, row, index: t.rows().length - 1 });
              }
            }
            return answer;
          },
        }),
        makeRows(30),
      );
      await t.drain();
      t.grid.selectAllMatching();
      const pending = materialiseSelection(t.grid, { limit: 100 });
      await t.drain();
      const result = await pending;
      if (times === 2)
        expect(result).toMatchObject({ status: "error", error: { kind: "adapter" } });
      else {
        const rows = result.status === "ready" ? result.rows.map((r) => r.id).sort() : [];
        expect(rows).toEqual(
          t
            .rows()
            .map((r) => r.id)
            .sort(),
        );
      }
    }
  });

  it("T-SL-73 a ticked row that came back while it was asked for is not pruned", async () => {
    const t = setup();
    await t.drain();
    t.grid.selectRows(["r1", "r2"]);
    const row = t.rows()[1]!;
    t.set(t.rows().filter((r) => r !== row));
    t.hold("materialise");
    const pruned: string[] = [];
    t.grid.events.selectionPruned.subscribe((e) => pruned.push(...e.ids));
    const pending = materialiseSelection(t.grid, { limit: 100 });
    await t.drain();
    t.set([...t.rows(), row]);
    t.patch({ kind: "row-update", rowId: "r1", row, previousRow: row });
    await t.drain();
    t.release("materialise");
    await t.drain();
    expect((await pending).status).toBe("ready");
    expect({ ticked: ids(t.grid), pruned }).toEqual({ ticked: ["r1", "r2"], pruned: [] });
  });

  it("T-SL-73 only a row that the server does not have when it is asked for it is pruned", async () => {
    const t: Server = setup({}, (a) => ({
      ...a,
      // A server that answers with less than it was asked for, and does not say so.
      getRows: async (q, ctx) => {
        const answer = await a.getRows(q, ctx);
        if (ctx?.reason?.kind !== "aux" || !answer.ok || answer.value.kind !== "flat")
          return answer;
        return { ok: true, value: { ...answer.value, rows: answer.value.rows.slice(0, 3) } };
      },
    }));
    await t.drain();
    t.grid.selectRows([...picks, "nobody"]);
    const pending = materialiseSelection(t.grid, { limit: 100 });
    await t.drain(20);
    const result = await pending;
    expect(result.status === "ready" && result.rows).toHaveLength(10);
    expect(ids(t.grid)).toEqual(picks);
  });

  it("T-SL-74 rows ticked under a select-all that the filter hides are in the rows and in the export", async () => {
    const sent: ExportRequest<Row>[] = [];
    const t = setup({}, (a) => ({
      ...a,
      capabilities: { ...a.capabilities, exportSelectionFilter: true },
      exportRows: (r, ctx) => {
        sent.push(r);
        return a.exportRows!(r, ctx);
      },
    }));
    await t.drain();
    t.grid.setFilter(eq("ccy", "EUR"));
    await t.drain();
    t.grid.selectAllMatching();
    t.grid.deselectRows(["r1"]); // EUR
    // And one of GBP, which the filter of the select-all does not match.
    const include = new Map([["r0", null]]);
    expect(t.grid.setSelection({ ...t.grid.getSelection(), include }).ok).toBe(true);
    const pending = materialiseSelection(t.grid, { limit: 500 });
    await t.drain();
    const result = await pending;
    const want = t.rows().filter((r) => r.id === "r0" || (r.ccy === "EUR" && r.id !== "r1"));
    const wanted = want.map((r) => r.id).sort();
    expect(result.status === "ready" && result.rows.map((r) => r.id).sort()).toEqual(wanted);
    const file = await t.grid.exportData({ format: "csv", scope: "selection" });
    expect(sent[0]!.selection).toBeUndefined();
    const lines = file.ok ? String(file.value.content).trim().split("\n").slice(1) : [];
    expect(lines.map((line) => line.split(",")[0]).sort()).toEqual(wanted);
  });
});
