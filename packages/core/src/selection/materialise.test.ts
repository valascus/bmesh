/** The rows of a selection for an action: exactly these, or an error (DV-05-43). */
import { describe, expect, it } from "vitest";
import type { Adapter } from "../adapter/adapter";
import { ok } from "../adapter/errors";
import type { ExportRequest } from "../adapter/export-request";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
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

  /** Ten rows a page of r0 to r29; `act` changes the server after the first page of the first read. */
  const inPages = async (act: (t: Server) => void, tweak = (a: Adapter<Row>) => a) => {
    let acted = false;
    const t: Server = setup(
      {},
      (a) =>
        tweak({
          ...a,
          capabilities: { ...a.capabilities, maxPageSize: 10 },
          getRows: async (q, ctx) => {
            const answer = await a.getRows(q, ctx);
            if (!acted && ctx?.reason?.kind === "aux" && ctx.reason.op === "materialise") {
              acted = true;
              act(t);
            }
            return answer;
          },
        }),
      makeRows(30),
    );
    await t.drain();
    t.grid.selectAllMatching();
    const pending = materialiseSelection(t.grid, { limit: 100 });
    await t.drain(20);
    const result = await pending;
    const rows = result.status === "ready" ? result.rows.map((r) => r.id).sort() : result.status;
    return {
      rows,
      server: t
        .rows()
        .map((r) => r.id)
        .sort(),
    };
  };
  const without = (t: Server, ...gone: string[]) => t.rows().filter((r) => !gone.includes(r.id));
  const at = (t: Server, id: string): Row => t.rows().find((r) => r.id === id)!;
  const fresh = (t: Server): Row => ({ ...t.rows()[0]!, id: "new" });
  it.each<[string, (t: Server) => void]>([
    [
      "one goes from the page that was read, one comes behind it",
      (t) => t.set([...without(t, "r2"), fresh(t)]),
    ],
    [
      "one that was read is behind it now, one came before, one went",
      (t) => t.set([fresh(t), ...without(t, "r2", "r25"), at(t, "r2")]),
    ],
    [
      "one that was not read is before it now, one went",
      (t) => t.set([at(t, "r25"), ...without(t, "r2", "r25")]),
    ],
    [
      "the same, and one came behind it, all of it announced",
      (t) => {
        const [gone, moved] = [at(t, "r2"), at(t, "r25")];
        t.set([moved, ...without(t, "r2", "r25"), fresh(t)]);
        t.patch({ kind: "row-delete", rowId: "r2", row: gone, index: 2 });
        t.patch({ kind: "row-move", rowId: "r25", fromIndex: 24, toIndex: 0 });
        t.patch({ kind: "row-insert", rowId: "new", row: fresh(t), index: 29 });
      },
    ],
  ])("T-SL-72 between two pages %s: the rows are read again", async (_name, act) => {
    const { rows, server } = await inPages(act);
    expect(rows).toEqual(server);
  });

  it("T-SL-72 a row that comes twice over cursor pages is read again", async () => {
    const adapter = new InMemoryAdapter<Row>({
      rows: makeRows(30),
      columns: [{ id: "id", field: "id", type: "string" }],
      getRowId: (r) => r.id,
      capabilities: { pagination: "cursor", totalCount: "none", maxPageSize: 10 },
    });
    const getRows = adapter.getRows.bind(adapter);
    let first: Row | undefined;
    let twice = true;
    adapter.getRows = async (q, ctx) => {
      const answer = await getRows(q, ctx);
      const aux = (ctx as { reason?: { kind: string } } | undefined)?.reason?.kind === "aux";
      if (!aux || !answer.ok || answer.value.kind !== "flat") return answer;
      const { rows } = answer.value;
      first ??= rows[2];
      if (!twice || rows.includes(first!)) return answer;
      // It was moved behind the first page, in the place of another one.
      twice = false;
      return ok({ ...answer.value, rows: [first!, ...rows.slice(1)] });
    };
    const t = setup({ adapter });
    await t.drain();
    t.grid.selectAllMatching();
    const pending = materialiseSelection(t.grid, { limit: 100 });
    await t.drain(20);
    const result = await pending;
    expect(twice).toBe(false);
    expect(result.status === "ready" && result.rows).toHaveLength(30);
  });

  it("T-SL-72 a server that stops before the rows it counts is an error, not a shorter list", async () => {
    const { rows } = await inPages(
      () => {},
      (a) => ({
        ...a,
        getRows: async (q, ctx) => {
          const answer = await a.getRows(q, ctx);
          const late = q.range.kind === "offset" && q.range.offset > 5;
          if (ctx?.reason?.kind !== "aux" || !late || !answer.ok || answer.value.kind !== "flat")
            return answer;
          return { ok: true, value: { ...answer.value, rows: answer.value.rows.slice(0, 1) } };
        },
      }),
    );
    expect(rows).toBe("error");
  });

  it("T-SL-73 a ticked row that came back after the server was asked for it is not pruned", async () => {
    let asked = 0;
    const row = makeRows(3)[1]!;
    const t: Server = setup({}, (a) => ({
      ...a,
      getRows: async (q, ctx) => {
        const answer = await a.getRows(q, ctx);
        if (ctx?.reason?.kind === "aux" && ctx.reason.op === "materialise") asked += 1;
        if (asked === 2) {
          asked += 1;
          // This answer says that it does not exist; it does by the time it arrives.
          t.set([...t.rows(), row]);
          t.patch({ kind: "row-update", rowId: "r1", row, previousRow: row });
        }
        return answer;
      },
    }));
    await t.drain();
    t.grid.selectRows(["r1", "r2"]);
    t.set(t.rows().filter((r) => r.id !== "r1"));
    const pruned: string[] = [];
    t.grid.events.selectionPruned.subscribe((e) => pruned.push(...e.ids));
    const pending = materialiseSelection(t.grid, { limit: 100 });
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
