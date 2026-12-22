/** Third review of P4: a grouped view that never stops asking. */
import { describe, expect, it } from "vitest";
import { createGrid } from "../grid/create-grid";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { open, type Item } from "./soak.harness";

const LIMIT = 40;

describe("review 3, grouped requests", () => {
  it("REVIEW3-50 opening the groups of a field that is not a column asks a bounded number of times", async () => {
    type Row = { id: string; name: string; tag: number };
    const memory = new InMemoryAdapter<Row>({
      rows: ["a", "b", "c", "d"].map((id, i) => ({ id, name: id, tag: i % 2 })),
      columns: [{ id: "name", field: "name", type: "string" }],
      getRowId: (r) => r.id,
    });
    const asked: string[] = [];
    const getRows = memory.getRows.bind(memory);
    // After LIMIT requests the adapter goes silent, or the microtasks would never end.
    memory.getRows = async (query, ctx) => {
      asked.push(JSON.stringify([query.range, query.filter, query.groupBy]));
      if (asked.length > LIMIT) return new Promise(() => {});
      return getRows(query, ctx);
    };
    const grid = createGrid<Row>({
      adapter: memory,
      getRowId: (r) => r.id,
      initialViewport: { containerHeight: 400, rowHeight: 32 },
    });
    await new Promise((r) => setTimeout(r, 80));
    grid.setGroupBy([{ field: "tag" }]);
    await new Promise((r) => setTimeout(r, 80));
    const before = asked.length;
    grid.expandAllGroups();
    await new Promise((r) => setTimeout(r, 200));
    grid.destroy();
    expect(asked.length - before).toBeLessThanOrEqual(6);
  });

  it.each([
    ["exact", true],
    ["exact", false],
    ["approximate", true],
    ["none", true],
  ] as const)(
    "REVIEW3-51 a group that says 5 rows and answers none is not asked for ever (count %s, native %s)",
    async (count, native) => {
      const rows: Partial<Item>[] = Array.from({ length: 20 }, (_, i) => ({ region: `R${i % 4}` }));
      const { grid, clock, server, log } = await open(rows, { groupBy: ["region"], count, native });
      const view = server.view.bind(server);
      const group = grid.getSnapshot().rows.find((r) => r.kind === "group")!;
      const at = log.length;
      // From here on a request for the rows of a group finds none.
      server.view = (q) => (at <= log.length - 1 && log.at(-1)!.path !== "" ? [] : view(q));
      grid.toggleGroup(group.rowId!);
      await clock.run(6000);
      grid.destroy();
      expect(log.length - at).toBeLessThanOrEqual(3);
    },
  );
});
