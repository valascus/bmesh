/**
 * T-BC-52: an answer that is none, or not the one that was asked for, is an error where it lands. It
 * settles once, asks for nothing more, and a retry with a good answer shows the rows.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Adapter, GetRowsResult } from "../adapter/adapter";
import type { GridError } from "../adapter/errors";
import { createGrid } from "../grid/create-grid";
import { childRows } from "../rows/child-rows";
import type { FetchHarness } from "./fetch-determinism.harness";
import {
  answer,
  goTo,
  ids,
  kinds,
  makeRows,
  memory,
  mount,
  ranges,
  regionId,
  stateOf,
  type Row,
} from "./group-fetch.harness";

const unhandled: unknown[] = [];
const onUnhandled = (reason: unknown): void => void unhandled.push(reason);
beforeEach(() => {
  unhandled.length = 0;
  process.on("unhandledRejection", onUnhandled);
});
afterEach(() => {
  process.off("unhandledRejection", onUnhandled);
  expect(unhandled).toEqual([]);
});

type Alter = (good: GetRowsResult<Row>) => unknown;
/** `gate.bad` changes what the adapter answers, for as long as it is set. */
const gated = (
  rows: readonly Row[],
  options: Parameters<typeof memory>[1] = {},
): {
  adapter: Adapter<Row>;
  gate: { bad?: Alter | undefined; badChildren?: Alter | undefined };
} => {
  const inner = memory(rows, options);
  const gate: { bad?: Alter | undefined; badChildren?: Alter | undefined } = {};
  const through = async (read: Promise<GetRowsResult<Row>>, alter: Alter | undefined) => {
    const good = await read;
    return (alter ? alter(good) : good) as GetRowsResult<Row>;
  };
  return {
    gate,
    adapter: {
      capabilities: inner.capabilities,
      columns: inner.columns,
      getRows: (query) => through(inner.getRows(query), gate.bad),
      getGroupChildren: (req) => through(inner.getGroupChildren(req), gate.badChildren),
    },
  };
};
const value = (good: GetRowsResult<Row>) => (good as Extract<typeof good, { ok: true }>).value;
const rowsOf = (good: GetRowsResult<Row>): readonly Row[] =>
  (value(good) as { rows: readonly Row[] }).rows;
const groupsOf = (good: GetRowsResult<Row>) =>
  (value(good) as unknown as { groups: readonly Record<string, unknown>[] }).groups;
const withRows = (good: GetRowsResult<Row>, rows: unknown) => ({
  ok: true,
  value: { ...value(good), rows },
});
const withGroups = (good: GetRowsResult<Row>, groups: unknown) => ({
  ok: true,
  value: { ...value(good), groups },
});
const without = (good: GetRowsResult<Row>, key: string) => {
  const { [key]: _gone, ...rest } = value(good) as unknown as Record<string, unknown>;
  return { ok: true, value: rest };
};

type Case = readonly [name: string, alter: Alter, says: string];
const NO_RESULT: readonly Case[] = [
  ["nothing", () => undefined, "{ ok, value }"],
  ["null", () => null, "{ ok, value }"],
  ["a bare list", rowsOf, "{ ok, value }"],
  ["the answer without a result around it", value, "{ ok, value }"],
  ["ok without a value", () => ({ ok: true }), "{ ok, value }"],
  ["a failure without an error", () => ({ ok: false }), "{ ok, value }"],
];
/** No result at all, or one with something else in it than what was asked for. */
const kindOf = (says: string): string => (says === "{ ok, value }" ? "adapter" : "validation");
const BAD_ROWS: readonly Case[] = [
  ...NO_RESULT,
  ["no kind", (good) => without(good, "kind"), '"flat"'],
  ["an unknown kind", (g) => ({ ok: true, value: { ...value(g), kind: "tree" } }), '"flat"'],
  [
    "groups",
    (g) => ({ ok: true, value: { kind: "grouped", groups: [], totalCount: rowsOf(g).length } }),
    '"flat"',
  ],
  ["no rows", (good) => without(good, "rows"), "rows"],
  ["rows that are no list", (good) => withRows(good, { 0: rowsOf(good)[0] }), "rows"],
  [
    "a row without an id",
    (good) => withRows(good, [{ n: 1 }, ...rowsOf(good).slice(1)]),
    "undefined",
  ],
  ["a row that is null", (good) => withRows(good, [null, ...rowsOf(good).slice(1)]), "null"],
  [
    "an id that is a number",
    (g) =>
      withRows(
        g,
        rowsOf(g).map((row, id) => ({ ...row, id })),
      ),
    "String(id)",
  ],
  ["an empty id", (good) => withRows(good, [{ ...rowsOf(good)[0]!, id: "" }]), 'not ""'],
  ["one id twice", (good) => withRows(good, [rowsOf(good)[1], ...rowsOf(good).slice(1)]), '"0-1"'],
];
const BAD_GROUPS: readonly Case[] = [
  ...NO_RESULT.filter(([name]) => name !== "a bare list"),
  ["no kind", (good) => without(good, "kind"), '"grouped"'],
  ["rows", () => ({ ok: true, value: { kind: "flat", rows: [], totalCount: 0 } }), '"grouped"'],
  ["no groups", (good) => without(good, "groups"), "groups"],
  ["a group that is null", (good) => withGroups(good, [null]), "region"],
  [
    "groups of another field",
    (good) =>
      withGroups(
        good,
        groupsOf(good).map((g) => ({ ...g, field: "account" })),
      ),
    "region",
  ],
  [
    "a group without a path",
    (good) =>
      withGroups(
        good,
        groupsOf(good).map(({ path: _gone, ...g }) => g),
      ),
    "region",
  ],
  ["one group twice", (good) => withGroups(good, [groupsOf(good)[0], groupsOf(good)[0]]), "twice"],
  [
    "inline rows with one id twice",
    (good) =>
      withGroups(
        good,
        groupsOf(good).map((g) => ({
          ...g,
          children: { kind: "rows", rows: [{ id: "x" }, { id: "x" }] },
        })),
      ),
    '"x"',
  ],
];

const flat = { initialState: stateOf({ groupBy: [] }) };
const errorOf = (h: FetchHarness<Row>): GridError | undefined => {
  const { queryState } = h.grid.getSnapshot();
  return queryState.kind === "error"
    ? queryState.error
    : "blockError" in queryState
      ? queryState.blockError
      : undefined;
};
const expectAtRest = async (h: FetchHarness<Row>): Promise<void> => {
  h.adapter.resetCalls();
  await answer(h, 10);
  expect(h.adapter.calls).toEqual([]);
};

describe("T-BC-52 a bad answer is an error, once", () => {
  it.each(BAD_ROWS)("rows: %s", async (_name, alter, says) => {
    const { adapter, gate } = gated(makeRows(1, 40));
    gate.bad = alter;
    const h = await mount(adapter, { network: {}, ...flat });
    expect(h.grid.getSnapshot().queryState.kind).toBe("error");
    expect(errorOf(h)).toMatchObject({ kind: kindOf(says) });
    expect(errorOf(h)!.message).toContain(says);
    expect(h.adapter.calls).toHaveLength(1);
    await expectAtRest(h);
    gate.bad = undefined;
    h.grid.retry();
    await answer(h);
    expect(h.adapter.calls).toHaveLength(1);
    expect(errorOf(h)).toBeUndefined();
    expect(ids(h).slice(0, 3)).toEqual(["0-0", "0-1", "0-2"]);
    h.destroy();
  });

  it.each(BAD_GROUPS)("groups: %s", async (_name, alter, says) => {
    const { adapter, gate } = gated(makeRows(3, 4));
    gate.bad = alter;
    const h = await mount(adapter, { network: {} });
    expect(h.grid.getSnapshot().queryState.kind).toBe("error");
    expect(errorOf(h)).toMatchObject({ kind: kindOf(says) });
    expect(errorOf(h)!.message).toContain(says);
    expect(h.adapter.calls).toHaveLength(1);
    await expectAtRest(h);
    gate.bad = undefined;
    h.grid.retry();
    await answer(h);
    expect(errorOf(h)).toBeUndefined();
    expect(ids(h)).toEqual([0, 1, 2].map(regionId));
    h.destroy();
  });

  it.each(BAD_ROWS)("the rows of a group: %s", async (_name, alter, says) => {
    const { adapter, gate } = gated(makeRows(2, 4));
    gate.badChildren = alter;
    const h = await mount(adapter, { network: {} });
    h.grid.toggleGroup(regionId(0));
    await answer(h);
    // The groups stay, and only the rows of this one show the error.
    expect(h.grid.getSnapshot().queryState.kind).toBe("success");
    expect(errorOf(h)).toMatchObject({ kind: kindOf(says) });
    expect(errorOf(h)!.message).toContain(says);
    expect(ids(h)).toContain(regionId(1));
    await expectAtRest(h);
    gate.badChildren = undefined;
    h.grid.retry();
    await answer(h);
    expect(errorOf(h)).toBeUndefined();
    expect(kinds(h)).toEqual(["group", "data", "data", "data", "data", "group"]);
    h.destroy();
  });

  it("a refresh that brings a bad answer keeps the rows", async () => {
    const { adapter, gate } = gated(makeRows(1, 40));
    const h = await mount(adapter, { network: {}, ...flat });
    const before = ids(h);
    const phases: string[] = [];
    h.grid.diagnostics.subscribe((e) => {
      if ("phase" in e) phases.push(e.outcome ?? e.phase);
    });
    gate.bad = () => undefined;
    h.grid.refresh();
    await answer(h);
    expect(phases).toEqual(["queued", "start", "error"]);
    expect(ids(h)).toEqual(before);
    expect(errorOf(h)).toMatchObject({ kind: "adapter" });
    await expectAtRest(h);
    h.destroy();
  });

  it("an answer that comes after another query is dropped, however bad", async () => {
    const { adapter, gate } = gated(makeRows(1, 40));
    gate.bad = (good) => (gate.bad ? withRows(good, undefined) : good);
    const h = await mount(adapter, { network: { ignoresAbort: true }, ...flat });
    h.grid.retry();
    await h.settle();
    h.grid.setSort([{ field: "n", direction: "desc" }]);
    await h.settle();
    gate.bad = undefined;
    await answer(h);
    expect(errorOf(h)).toBeUndefined();
    expect(ids(h)[0]).toBe("0-39");
    h.destroy();
  });

  it("equal dates that a server sends as two groups are one group twice", async () => {
    const { adapter, gate } = gated(makeRows(2, 2));
    gate.bad = (good) =>
      withGroups(
        good,
        // Its path says which group it is.
        groupsOf(good).map((group) => ({
          ...group,
          key: new Date(0),
          path: [{ field: group.field, key: new Date(0) }],
        })),
      );
    const h = await mount(adapter, { network: {} });
    expect(errorOf(h)!.message).toContain("twice");
    h.destroy();
  });
});

describe("T-BC-52 rows that getRowId does not know", () => {
  it("what it throws is in the message, and nothing loads for ever", async () => {
    const inner = memory(makeRows(1, 5));
    const grid = createGrid<Row>({
      adapter: inner,
      getRowId: (row) => (row as unknown as { meta: { key: string } }).meta.key,
    });
    await new Promise((resolve) => setTimeout(resolve, 60));
    const { queryState } = grid.getSnapshot();
    expect(queryState).toMatchObject({ kind: "error", error: { kind: "validation" } });
    expect(queryState.kind === "error" && queryState.error.message).toContain("TypeError");
    grid.destroy();
  });
});

describe("T-BC-52 a bad answer is not completed with a further read", () => {
  const cases: readonly (readonly [string, boolean, Alter])[] = [
    [
      "groups for rows",
      false,
      (good) => ({
        ok: true,
        value: {
          kind: "grouped",
          totalCount: 90,
          groupCount: 90,
          groups: [
            {
              kind: "group",
              id: "g",
              level: 0,
              field: "region",
              key: "x",
              path: [{ field: "region", key: "x" }],
              rowCount: rowsOf(good).length,
              aggregations: {},
            },
          ],
        },
      }),
    ],
    [
      "one id twice in a short page",
      false,
      (good) => withRows(good, [rowsOf(good)[0], rowsOf(good)[0]]),
    ],
    [
      "groups of another field",
      true,
      (good) => withGroups(good, [{ ...groupsOf(good)[0], field: "account" }]),
    ],
  ];
  it.each(cases)("%s", async (_name, isGrouped, alter) => {
    const { adapter, gate } = gated(isGrouped ? makeRows(90, 1) : makeRows(1, 90));
    let first = true;
    gate.bad = (good) => {
      if (!first) return good;
      first = false;
      return alter(good);
    };
    const h = await mount(adapter, { network: {}, ...(isGrouped ? {} : flat) });
    expect(ranges(h)).toHaveLength(1);
    expect(errorOf(h)).toMatchObject({ kind: "validation" });
    expect(h.grid.getSnapshot().queryState.kind).toBe("error");
    h.destroy();
  });

  it("the second part of a short page is checked as well", async () => {
    const { adapter, gate } = gated(makeRows(1, 90));
    let calls = 0;
    gate.bad = (good) => {
      calls += 1;
      return calls === 1 ? withRows(good, rowsOf(good).slice(0, 10)) : without(good, "kind");
    };
    const h = await mount(adapter, { network: {}, ...flat });
    expect(ranges(h)).toHaveLength(2);
    expect(errorOf(h)!.message).toContain('"flat"');
    await expectAtRest(h);
    h.destroy();
  });
});

describe("T-BC-52 rows that move between two pages stay legal", () => {
  it("a page that has a row of the page before it lands", async () => {
    const { adapter, gate } = gated(makeRows(1, 300), { capabilities: { maxPageSize: 50 } });
    const h = await mount(adapter, { network: {}, prefetchRows: 0, ...flat });
    gate.bad = (good) =>
      withRows(good, [{ ...rowsOf(good)[0]!, id: "0-49" }, ...rowsOf(good).slice(1)]);
    await goTo(h, 60);
    expect(errorOf(h)).toBeUndefined();
    expect(ids(h)).toContain("0-61");
    h.destroy();
  });
});

describe("T-BC-52 the lines of a row", () => {
  interface Parent {
    id: string;
    childCount: number;
  }
  const open = async (lines: unknown) => {
    const inner = memory([]);
    let answered = lines;
    let asked = 0;
    const grid = createGrid<Parent>({
      adapter: {
        capabilities: inner.capabilities,
        columns: [{ id: "id", field: "id", type: "string" }],
        getRows: async () => ({
          ok: true,
          value: { kind: "flat", rows: [{ id: "p", childCount: 2 }], totalCount: 1 },
        }),
        getChildren: async () => {
          asked += 1;
          return answered as never;
        },
      },
      getRowId: (row) => row.id,
      childRows: childRows(),
    });
    const wait = (): Promise<unknown> => new Promise((resolve) => setTimeout(resolve, 60));
    await wait();
    grid.toggleChildren("p");
    await wait();
    return { grid, wait, asked: () => asked, set: (next: unknown) => void (answered = next) };
  };
  it.each([
    ["nothing", undefined],
    ["ok without lines", { ok: true }],
    ["no list", { ok: true, value: { rows: [] } }],
    ["a line without an id", { ok: true, value: [{ childCount: 0 }] }],
  ])("%s is an error to retry", async (_name, lines) => {
    const { grid, wait, asked, set } = await open(lines);
    expect(grid.getChildRowsState("p")).toMatchObject({ status: "error" });
    expect(asked()).toBe(1);
    set({ ok: true, value: [{ id: "a" }, { id: "b" }] });
    grid.retryChildren("p");
    await wait();
    expect(grid.getChildRowsState("p")).toEqual({ status: "ready", count: 2 });
    grid.destroy();
  });
});

describe("T-BC-52 requests next to the rows", () => {
  it("totals that get no result are an error, not loading for ever", async () => {
    const { totals } = await import("../totals/totals");
    const inner = memory(makeRows(1, 5));
    const grid = createGrid<Row>({
      adapter: {
        capabilities: inner.capabilities,
        columns: inner.columns,
        getRows: async (query, ctx) =>
          ctx?.reason?.kind === "aux" ? (undefined as never) : inner.getRows(query),
      },
      getRowId: (row) => row.id,
      totals: totals({ columns: ["n"] }),
    });
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(grid.getSnapshot().totals).toMatchObject({
      status: "error",
      error: { kind: "adapter" },
    });
    grid.destroy();
  });
});
