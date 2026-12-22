/**
 * What a grouped view may ask on its own (P4, third review): expanding groups that are not there,
 * answers of the wrong kind, and the bound on requests at rest (`MAX_ASKS`).
 */
import { describe, expect, it } from "vitest";
import type { Adapter, GetRowsResponse } from "../adapter/adapter";
import { ok } from "../adapter/errors";
import { createGrid } from "../grid/create-grid";
import type { GroupRow } from "../grouping/group-rows";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { createFlights, MAX_ASKS, singleRequest } from "./flights";
import { open, prng, type Item } from "./soak.harness";

const rows = (count: number, groups = 4): Partial<Item>[] =>
  Array.from({ length: count }, (_, i) => ({ region: `R${i % groups}`, account: `A${i % 3}` }));

/** An adapter in front of another one: `change` may replace an answer. */
const altered = (
  inner: Adapter<Item>,
  change: (answer: GetRowsResponse<Item>, path: readonly unknown[]) => GetRowsResponse<Item>,
): Adapter<Item> => ({
  ...inner,
  getRows: async (query, ctx) => {
    const answer = await inner.getRows(query, ctx);
    return answer.ok ? ok(change(answer.value, [])) : answer;
  },
  ...(inner.getGroupChildren
    ? {
        getGroupChildren: async (request) => {
          const answer = await inner.getGroupChildren!(request);
          return answer.ok ? ok(change(answer.value, request.path)) : answer;
        },
      }
    : {}),
});

describe("What a grouped view asks on its own", () => {
  it("T-GT-36 a groupBy that is refused leaves a flat view, where expanding groups asks for nothing", async () => {
    type Row = { id: string; name: string; tag: number };
    const memory = new InMemoryAdapter<Row>({
      rows: ["a", "b", "c", "d"].map((id, i) => ({ id, name: id, tag: i % 2 })),
      columns: [{ id: "name", field: "name", type: "string" }],
      getRowId: (r) => r.id,
    });
    let asked = 0;
    const getRows = memory.getRows.bind(memory);
    // Goes silent in the end: the microtasks of a loop would never let the test finish.
    memory.getRows = async (query, ctx) =>
      (asked += 1) > 40 ? new Promise(() => {}) : getRows(query, ctx);
    const grid = createGrid<Row>({
      adapter: memory,
      getRowId: (r) => r.id,
      initialViewport: { containerHeight: 400, rowHeight: 32 },
    });
    const wait = () => new Promise((r) => setTimeout(r, 80));
    await wait();
    expect(grid.setGroupBy([{ field: "tag" }])).toMatchObject({
      ok: false,
      error: { kind: "validation" },
    });
    await wait();
    const before = asked;
    for (const change of [
      () => grid.expandAllGroups(),
      () => grid.collapseAllGroups(),
      () => grid.setGroupExpansion(["group:name:1"]),
    ]) {
      expect(change().ok).toBe(true);
      await wait();
    }
    expect(asked).toBe(before);
    expect(grid.getSnapshot().rows.map((r) => r.rowId)).toEqual(["a", "b", "c", "d"]);
    grid.destroy();
  });

  it("T-GT-37 the expansion set on a flat view applies once the view is grouped", async () => {
    const { grid, clock, shown, problems, log } = await open(rows(20));
    grid.expandAllGroups();
    await clock.run(500);
    expect(log).toHaveLength(1);
    grid.setGroupBy([{ field: "region" }]);
    await clock.run(1_000);
    expect(shown().filter((id) => id.startsWith("group:"))).toHaveLength(4);
    expect(problems()).toEqual([]);
    grid.destroy();
  });

  it.each([true, false])(
    "T-GT-38 an adapter that ignores groupBy: one request, an error, one request per retry (native %s)",
    async (native) => {
      const { grid, clock, connect, server, log } = await open(rows(20), { native });
      const inner = connect(server);
      const flat = ({ groupBy: _ignored, ...query }: Parameters<typeof inner.getRows>[0]) => query;
      grid.setAdapter({ ...inner, getRows: (query, ctx) => inner.getRows(flat(query), ctx) });
      await clock.run(1_000);
      let at = log.length;
      grid.setGroupBy([{ field: "region" }]);
      grid.expandAllGroups();
      await clock.run(5_000);
      expect(log.length - at).toBe(1);
      // The rows of the flat view stay, dimmed, next to the error (INV-15).
      expect(grid.getSnapshot().queryState).toMatchObject({
        kind: "refreshing",
        blockError: { kind: "validation" },
      });
      at = log.length;
      grid.retry();
      await clock.run(5_000);
      expect(log.length - at).toBe(1);
      expect(grid.getSnapshot().queryState).toMatchObject({ blockError: { kind: "validation" } });
      grid.setGroupBy([]);
      await clock.run(1_000);
      expect(grid.getSnapshot().queryState.kind).toBe("success");
      grid.destroy();
    },
  );

  it.each([true, false])(
    "T-GT-39 an adapter that answers every level with the first one: an error in the group (native %s)",
    async (native) => {
      const { grid, clock, connect, server, log } = await open(rows(24), { native });
      const inner = connect(server, { native });
      const first = (query: Parameters<typeof inner.getRows>[0]) => ({
        ...query,
        groupBy: [{ field: "region" as const }],
      });
      grid.setAdapter({
        ...inner,
        getRows: (query, ctx) => inner.getRows(query.groupBy?.length ? first(query) : query, ctx),
        ...(native
          ? {
              getGroupChildren: (r) => inner.getRows({ ...first(r.query), range: r.range }),
            }
          : {}),
      });
      grid.setGroupBy([{ field: "region" }, { field: "account" }]);
      await clock.run(1_000);
      const at = log.length;
      grid.toggleGroup(grid.getSnapshot().rows[0]!.rowId);
      await clock.run(5_000);
      expect(log.length - at).toBe(1);
      const { rows: shown, queryState } = grid.getSnapshot();
      expect(shown.map((r) => r.kind).filter((k) => k === "group")).toHaveLength(4);
      expect(shown.filter((r) => r.kind === "placeholder" && r.state === "error")).not.toEqual([]);
      expect(queryState).toMatchObject({ kind: "success", blockError: { kind: "validation" } });
      grid.destroy();
    },
  );

  it("T-GT-40 inline children of the wrong kind are asked for instead", async () => {
    const { grid, clock, connect, server, problems } = await open(rows(24), { inline: true });
    // It knows one level only: the rows come where the groups of the second level belong.
    const inner = altered(connect(server), (answer) =>
      answer.kind === "flat"
        ? answer
        : {
            ...answer,
            groups: answer.groups.map(
              (group): GroupRow<Item> => ({
                ...group,
                children: { kind: "rows", rows: server.rows.slice(0, 2) },
              }),
            ),
          },
    );
    grid.setAdapter(inner);
    grid.setGroupBy([{ field: "region" }, { field: "account" }]);
    await clock.run(1_000);
    grid.toggleGroup(grid.getSnapshot().rows[0]!.rowId);
    await clock.run(2_000);
    expect(problems()).toEqual([]);
    grid.destroy();
  });

  it.each([
    ["exact", true],
    ["exact", false],
    ["approximate", true],
    ["none", true],
  ] as const)(
    "T-GT-41 a group that says 5 rows and answers none is not asked for ever (count %s, native %s)",
    async (count, native) => {
      const { grid, clock, server, log } = await open(rows(20), {
        groupBy: ["region"],
        count,
        native,
      });
      const view = server.view.bind(server);
      const group = grid.getSnapshot().rows.find((r) => r.kind === "group")!;
      const at = log.length;
      // From here on a request for the rows of a group finds none.
      server.view = (q) => (at <= log.length - 1 && log.at(-1)!.path !== "" ? [] : view(q));
      grid.toggleGroup(group.rowId!);
      await clock.run(6_000);
      grid.destroy();
      expect(log.length - at).toBeLessThanOrEqual(3);
    },
  );

  it("T-GT-42 a block that never stays loaded is asked for MAX_ASKS times, then it is an error", async () => {
    const asked: string[] = [];
    const failed: string[] = [];
    let epoch = 1;
    const flights = createFlights<Item>({
      ctx: { diagnostics: { epoch: () => epoch, endRequest: () => {} } as never },
      query: { rowKey: () => "view" },
      request: ({ reason }) => {
        asked.push(reason.kind);
        const answer = { kind: "grouped" as const, groups: [] };
        return { request: {} as never, result: Promise.resolve(ok(answer)) };
      },
      blockSize: () => 10,
      settleRequest: () => true,
      noteRefetchable: () => {},
      idle: () => {},
    });
    // As in the loop of the review: every answer is taken, its block dropped and asked for again.
    const ask = (): void =>
      flights.issue({
        cache: singleRequest(() => true),
        scope: "root",
        run: { first: 5, count: 1, priority: "visible" },
        reason: { kind: "window", direction: "down" },
        wants: "grouped",
        query: () => ({ range: { kind: "offset", offset: 50, limit: 10 } }),
        apply: () => {},
        landed: ask,
        fail: (_flight, error) => void failed.push(error.kind),
      });
    const settle = () => new Promise((r) => setTimeout(r, 20));
    ask();
    await settle();
    expect([asked.length, failed]).toEqual([MAX_ASKS, ["validation"]]);
    flights.renew(); // the user scrolled
    ask();
    await settle();
    expect([asked.length, failed.length]).toEqual([2 * MAX_ASKS, 2]);
    epoch += 1; // a refresh
    ask();
    await settle();
    expect([asked.length, failed.length]).toEqual([3 * MAX_ASKS, 3]);
  });

  it.each(Array.from({ length: 40 }, (_, i) => [i + 1]))(
    "T-GT-43 a server that contradicts itself is left alone in the end (seed %i)",
    async (seed) => {
      const rand = prng(seed);
      const int = (n: number) => Math.floor(rand() * n);
      const { grid, clock, connect, server, log } = await open(rows(60, 12), {
        groupBy: ["region", "account"],
        count: rand() < 0.5 ? "exact" : "approximate",
        native: rand() < 0.5,
        inline: rand() < 0.2,
      });
      const config = { native: rand() < 0.5, inline: rand() < 0.2 };
      grid.setAdapter(
        altered(connect(server, config), (answer) => {
          if (rand() < 0.3) return answer;
          if (rand() < 0.1) return { kind: "flat", rows: server.rows.slice(0, int(30)) };
          if (answer.kind === "flat") {
            return { ...answer, rows: answer.rows.slice(0, int(12)), totalCount: int(40) };
          }
          return {
            ...answer,
            groupCount: int(40),
            groups: answer.groups
              .slice(int(4), int(14))
              .map((group) => ({ ...group, rowCount: int(30), childCount: int(30) })),
          };
        }),
      );
      grid.expandAllGroups();
      for (const top of [0, 30, 5, 200]) {
        const at = log.length;
        grid.setViewport({ scrollTop: top * 32 });
        await clock.run(20_000);
        // Between two causes: at most MAX_ASKS requests start at one block.
        const starts = new Map<string, number>();
        for (const { path, range, query } of log.slice(at)) {
          if (range.kind !== "offset" || range.offset % 10 !== 0) continue; // the rest of a page
          const key = JSON.stringify([path, query.filter, range.offset]);
          starts.set(key, (starts.get(key) ?? 0) + 1);
        }
        expect(Math.max(0, ...starts.values())).toBeLessThanOrEqual(MAX_ASKS);
        const quiet = log.length;
        await clock.run(20_000);
        expect(log.length).toBe(quiet);
      }
      grid.destroy();
    },
  );
});
