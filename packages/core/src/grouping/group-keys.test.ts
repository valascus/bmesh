/**
 * A group means its rows (INV-6, INV-22): the count of a group, the rows that open under it, and the rows
 * that a tick selects, reads and exports are the same ones, whatever the values look like.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Adapter } from "../adapter/adapter";
import type { AdapterCapabilities } from "../adapter/capabilities";
import type { FilterExpr, Query } from "../adapter/query";
import type { ColumnDef } from "../columns/column-def";
import { blockExport } from "../export/block-export";
import { createGrid } from "../grid/create-grid";
import type { GridApi } from "../grid/grid-api";
import { encodePathKey, pathKeyOf } from "../group-tree/path-key";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import type { PatchObserver } from "../live/patch";
import { toggleGroupSelection } from "../selection/group-selection";
import { materialiseSelection } from "../selection/materialise";
import { scopedSelection } from "../selection/selection-store";

interface Row {
  readonly id: string;
  readonly [field: string]: unknown;
}

const settle = () => vi.advanceTimersByTimeAsync(3_000);
beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const equalities = (filter: FilterExpr<Row> | undefined): unknown[] =>
  !filter
    ? []
    : filter.kind === "and" || filter.kind === "or"
      ? filter.children.flatMap(equalities)
      : filter.kind === "not"
        ? equalities(filter.child)
        : filter.kind === "predicate" && filter.predicate.op === "eq"
          ? [filter.predicate.value]
          : [];

interface Options {
  readonly pagination?: "offset" | "cursor";
  readonly capabilities?: Partial<AdapterCapabilities>;
  readonly inline?: boolean;
  /** Plays a server: no children of its own, and nothing that the grid could know of its rows. */
  readonly remote?: boolean;
  readonly sourceId?: string;
  readonly grid?: Partial<Parameters<typeof createGrid<Row>>[0]>;
}

const mount = async (
  rows: readonly Row[],
  columns: readonly ColumnDef<Row>[],
  groupBy: readonly string[],
  { pagination = "offset", capabilities, inline, remote, sourceId, grid: more }: Options = {},
) => {
  const memory = new InMemoryAdapter<Row>({
    rows,
    columns,
    getRowId: (row) => row.id,
    pagination,
    ...(capabilities && { capabilities }),
    ...(inline && { groupChildren: "inline" }),
  });
  if (sourceId !== undefined) Object.assign(memory, { sourceId });
  const queries: Query<Row>[] = [];
  const getRows = memory.getRows.bind(memory);
  const getGroupChildren = memory.getGroupChildren.bind(memory);
  let native = 0;
  memory.getRows = (query, ctx) => {
    queries.push(query);
    return getRows(query, ctx);
  };
  memory.getGroupChildren = (request) => {
    native += 1;
    return getGroupChildren(request);
  };
  const adapter: Adapter<Row> = remote
    ? { columns: memory.columns, capabilities: memory.capabilities, getRows: memory.getRows }
    : memory;
  const grid = createGrid<Row>({
    adapter,
    getRowId: (row) => row.id,
    selection: scopedSelection(),
    exporter: blockExport(),
    ...more,
  });
  await settle();
  if (groupBy.length > 0) {
    const set = grid.setGroupBy(groupBy.map((field) => ({ field })) as never);
    expect(set.ok).toBe(true);
  }
  await settle();
  return {
    grid,
    memory,
    queries,
    native: () => native,
    sent: () => queries.flatMap(({ filter }) => equalities(filter)),
  };
};

const groupsOf = (grid: GridApi<Row>) =>
  grid.getSnapshot().rows.flatMap((row) => (row.kind === "group" ? [row] : []));
const shownIds = (grid: GridApi<Row>): string[] =>
  grid
    .getSnapshot()
    .rows.flatMap((row) => (row.kind === "data" ? [row.rowId] : []))
    .sort();

/** What an act would reach, said in four ways. */
const selected = async (grid: GridApi<Row>) => {
  const read = await materialiseSelection(grid, { limit: 1_000 });
  if (read.status !== "ready") throw new Error(JSON.stringify(read));
  const file = await grid.exportData({ format: "csv", scope: "selection", columns: ["id"] });
  if (!file.ok || file.value.kind !== "download") throw new Error(JSON.stringify(file));
  const [, ...lines] = (file.value.content as string).split("\r\n");
  return {
    count: grid.getSelectionCount(),
    acts: read.rows.map(({ id }) => id).sort(),
    csv: lines.sort(),
  };
};
const only = (ids: readonly string[]) => ({
  count: { value: ids.length, precision: "exact" },
  acts: ids,
  csv: ids,
});

const idColumn: ColumnDef<Row> = { id: "id", field: "id", type: "string" };
const at = (iso: string): Date => new Date(iso);

interface Case {
  readonly name: string;
  readonly column: Record<string, unknown>;
  readonly values: readonly unknown[];
  readonly more?: readonly Record<string, unknown>[];
  /** The rows of each group, by their place in `values`. */
  readonly groups: readonly (readonly number[])[];
}

const cases: readonly Case[] = [
  {
    name: "1.0 and 1.00 of an amount",
    column: { type: "currency", groupable: true },
    values: ["1.0", "1.00", 1, "2.50", "2.5", "12345678901234567.10", "12345678901234567.1"],
    groups: [
      [0, 1, 2],
      [3, 4],
      [5, 6],
    ],
  },
  {
    name: "A and a under a filterValue",
    column: { type: "string", filterValue: (row: Row) => String(row.v).toLowerCase() },
    values: ["A", "a", "B"],
    groups: [[0, 1], [2]],
  },
  {
    name: '1 and "1" of a number',
    column: { type: "number" },
    values: [1, "1", 2],
    groups: [[0, 1], [2]],
  },
  {
    name: '1 and "1" of a text stay two groups',
    column: { type: "string" },
    values: [1, "1"],
    groups: [[0], [1]],
  },
  { name: "0 and -0", column: { type: "number" }, values: [0, -0, 1], groups: [[0, 1], [2]] },
  {
    name: "0 and -0 of a custom column",
    column: { type: "custom", groupable: true },
    values: [-0, 0, 1],
    groups: [[0, 1], [2]],
  },
  {
    name: "equal dates",
    column: { type: "date", timeZone: "Europe/Lisbon" },
    values: [at("2026-03-05T10:00:00Z"), at("2026-03-05T10:00:00Z"), at("2026-03-05T11:00:00Z")],
    groups: [[0, 1], [2]],
  },
  {
    name: "one moment as a Date, as text and in ms",
    column: { type: "date", timeZone: "Asia/Tokyo" },
    values: [
      at("2026-03-05T10:00:00Z"),
      "2026-03-05T11:00:00+01:00",
      Date.parse("2026-03-05T10:00:00Z"),
      "2026-03-05T19:00:00",
      "2026-03-05T19:00:00.000250",
    ],
    groups: [[0, 1, 2, 3], [4]],
  },
  {
    // An `eq` with a day means every hour of it.
    name: "a day next to an hour of that day",
    column: { type: "date", timeZone: "Europe/Lisbon" },
    values: ["2026-03-05", "2026-03-05", "2026-03-05T10:00:00", at("2026-03-05T00:00:00Z")],
    groups: [[0, 1, 3], [2]],
  },
  {
    name: "the hour that is there twice when the clock goes back, and the one that is not there",
    column: { type: "date", timeZone: "Europe/Lisbon" },
    values: [
      at("2026-10-25T00:30:00Z"),
      at("2026-10-25T01:30:00Z"),
      at("2026-10-25T09:30:00Z"),
      "2026-10-25T09:30",
      "2026-03-29T01:30",
    ],
    groups: [[0, 1], [2, 3], [4]],
  },
  {
    name: "text that is no date, null and nothing",
    column: { type: "date" },
    values: ["not a date", "2026-01-01", null, undefined, "not a date"],
    groups: [[0, 4], [1], [2], [3]],
  },
  {
    name: "moments before 1970",
    column: { type: "date", timeZone: "UTC" },
    values: [
      at("1955-11-05T06:15:00.250Z"),
      "1955-11-05T06:15:00.25",
      -1,
      "1969-12-31T23:59:59.999Z",
    ],
    groups: [
      [0, 1],
      [2, 3],
    ],
  },
  {
    name: "a bigint and its text",
    column: { type: "custom", groupable: true },
    values: [1n, 1n, "1", 2n],
    groups: [[0, 1, 2], [3]],
  },
  {
    name: "objects that say their value as text",
    column: { type: "custom", groupable: true },
    values: [{ toString: () => "x" }, { toString: () => "x" }, { toString: () => "y" }],
    groups: [[0, 1], [2]],
  },
  {
    name: "a filterValue that reads another field",
    column: { type: "string", filterValue: (row: Row) => row.other },
    values: ["x", "x", "y"],
    more: [{ other: "1" }, { other: "2" }, { other: "1" }],
    groups: [[0, 2], [1]],
  },
];

describe("T-GK-01 one key for the bucket, the path, the membership and both filters", () => {
  for (const { name, column, values, groups: expected, more = [] } of cases) {
    for (const pagination of ["offset", "cursor"] as const) {
      it(`${name} (${pagination} pages)`, async () => {
        const rows = values.map((v, i): Row => ({ id: `r${i}`, v, ...more[i] }));
        const columns = [
          idColumn,
          { id: "v", field: "v", ...column } as unknown as ColumnDef<Row>,
          { id: "other", field: "other", type: "string" } as unknown as ColumnDef<Row>,
        ];
        const { grid } = await mount(rows, columns, ["v"], { pagination });
        const want = expected.map((places) => places.map((i) => `r${i}`));
        const groups = groupsOf(grid);
        expect(groups.map(({ group }) => group.rowCount).sort()).toEqual(
          want.map(({ length }) => length).sort(),
        );
        const met: string[] = [];
        for (const { rowId, group } of groups) {
          expect(grid.toggleGroup(rowId).ok).toBe(true);
          await settle();
          const ids = shownIds(grid);
          met.push(ids.join());
          expect(ids).toHaveLength(group.rowCount);
          expect(grid.toggleGroup(rowId).ok).toBe(true);

          // Closed again, so that nothing on screen tells which rows are in it.
          expect(toggleGroupSelection(grid, rowId).ok).toBe(true);
          await settle();
          expect(await selected(grid)).toEqual(only(ids));
          // Without one of them, and after a refresh.
          grid.deselectRows([ids[0]!]);
          await settle();
          expect((await selected(grid)).acts).toEqual(ids.slice(1));
          expect(grid.refresh().ok).toBe(true);
          await settle();
          if (ids.length > 1) expect(await selected(grid)).toEqual(only(ids.slice(1)));
          grid.clearSelection();
          await settle();
        }
        expect(met.sort()).toEqual(want.map((ids) => ids.join()).sort());
        grid.destroy();
      });
    }
  }
});

describe("T-GK-02 what a user sees of a group", () => {
  const columns = [
    idColumn,
    { id: "v", field: "v", type: "currency", groupable: true },
    { id: "s", field: "s", type: "string", filterValue: (row: Row) => String(row.s).toLowerCase() },
    { id: "d", field: "d", type: "date" },
  ] as unknown as ColumnDef<Row>[];
  const day = at("2026-03-05T10:00:00Z");
  const rows: Row[] = [
    { id: "a", v: "1.00", s: "Paid", d: day },
    { id: "b", v: "1.0", s: "PAID", d: at("2026-03-05T10:00:00Z") },
  ];

  it("is the first value of its rows, as it was", async () => {
    for (const [field, value] of [
      ["v", "1.00"],
      ["s", "Paid"],
      ["d", day],
    ] as const) {
      const { grid } = await mount(rows, columns, [field]);
      expect(groupsOf(grid).map(({ group }) => group.key)).toEqual([value]);
      grid.destroy();
    }
  });

  it("the id and the path of a group do not change with the order of its rows", async () => {
    const { grid } = await mount(rows, columns, ["s"]);
    const [before] = groupsOf(grid);
    grid.toggleGroup(before!.rowId);
    await settle();
    grid.setSort([{ field: "id", direction: "desc" } as never]);
    await settle();
    const [after] = groupsOf(grid);
    expect(after!.group.key).toBe("PAID");
    expect(after!.rowId).toBe(before!.rowId);
    expect(after!.group.path).toEqual(before!.group.path);
    expect(after!.expanded).toBe(true);
    grid.destroy();
  });

  it("a plain value has the id that it always had", async () => {
    const { grid } = await mount(
      [
        { id: "a", v: 1, t: "x", b: true },
        { id: "b", v: 1, t: "x", b: true },
      ],
      [
        idColumn,
        { id: "v", field: "v", type: "number" },
        { id: "t", field: "t", type: "string" },
        { id: "b", field: "b", type: "boolean" },
      ] as unknown as ColumnDef<Row>[],
      ["v", "t", "b"],
    );
    grid.expandAllGroups();
    await settle();
    expect(groupsOf(grid).map(({ rowId }) => rowId)).toEqual([
      "group:v:number:1",
      'group:v:number:1|t:string:"x"',
      'group:v:number:1|t:string:"x"|b:boolean:true',
    ]);
    grid.destroy();
  });
});

describe("T-GK-03 a change of another field that the key reads", () => {
  const columns = [
    idColumn,
    { id: "s", field: "s", type: "string", filterValue: (row: Row) => row.other },
    { id: "other", field: "other", type: "string" },
    { id: "note", field: "note", type: "string" },
  ] as unknown as ColumnDef<Row>[];
  const rows: Row[] = [
    { id: "a", s: "x", other: "x", note: "" },
    { id: "b", s: "y", other: "y", note: "" },
    { id: "c", s: "y", other: "y", note: "" },
  ];

  for (const isOpen of [false, true]) {
    it(`brings the counts, the groups and the paths up to date (${isOpen ? "open" : "closed"})`, async () => {
      const { grid, memory } = await mount(rows, columns, ["s"]);
      const [x] = groupsOf(grid);
      if (isOpen) grid.expandAllGroups();
      await settle();
      expect(toggleGroupSelection(grid, x!.rowId).ok).toBe(true);
      grid.selectRows(["c"]);
      await settle();
      expect(await selected(grid)).toEqual(only(["a", "c"]));

      memory.setData(rows.map((row) => (row.id === "b" ? { ...row, other: "x" } : row)));
      await settle();
      expect(groupsOf(grid).map(({ group }) => group.rowCount)).toEqual([2, 1]);
      expect(await selected(grid)).toEqual(only(["a", "b", "c"]));

      // A ticked row that goes to the ticked group is no longer an exception to be counted twice.
      memory.setData(rows.map((row) => ({ ...row, other: "x" })));
      await settle();
      expect(groupsOf(grid).map(({ group }) => group.rowCount)).toEqual([3]);
      expect((await selected(grid)).acts).toEqual(["a", "b", "c"]);
      expect(grid.getSelectionCount().value).toBe(3);
      grid.destroy();
    });
  }

  it("a field that no key reads asks for nothing", async () => {
    const { grid, memory, queries, native } = await mount(rows, columns, ["s"]);
    grid.expandAllGroups();
    await settle();
    const before = queries.length + native();
    memory.setData(rows.map((row) => ({ ...row, note: "new" })));
    await settle();
    expect(queries.length + native()).toBe(before);
    grid.destroy();
  });
});

describe("T-GK-04 a group that equality cannot say", () => {
  const contains = [
    idColumn,
    { id: "v", field: "v", type: "string", filterOperators: ["contains"] },
  ] as unknown as ColumnDef<Row>[];
  const rows: Row[] = [
    { id: "a", v: "x" },
    { id: "b", v: "y" },
    { id: "c", v: "x" },
  ];

  for (const [name, options] of [
    ["offset pages", {}],
    ["cursor pages", { pagination: "cursor" }],
    ["children that come inline", { inline: true, remote: true }],
  ] as const) {
    it(`opens where the adapter brings its rows, and is not ticked: ${name}`, async () => {
      const { grid, sent } = await mount(rows, contains, ["v"], options);
      const [x] = groupsOf(grid);
      grid.selectRows(["b"]);
      await settle();
      const before = grid.getSelection();
      const refused = toggleGroupSelection(grid, x!.rowId);
      expect(refused).toMatchObject({ ok: false, error: { kind: "validation" } });
      expect(refused.ok || refused.error.message).toContain('"eq"');
      expect(grid.getSelection()).toBe(before);
      expect(grid.toggleGroup(x!.rowId).ok).toBe(true);
      await settle();
      expect(shownIds(grid)).toEqual(["a", "c"]);
      expect(sent()).toEqual([]);
      grid.destroy();
    });
  }

  it("cursor pages open by getGroupChildren with one request, as many as the filter took", async () => {
    const plain = [idColumn, { id: "v", field: "v", type: "string" }] as ColumnDef<Row>[];
    for (const [options, own] of [
      [{ pagination: "cursor" }, 1],
      [{ pagination: "cursor", remote: true }, 0],
    ] as const) {
      const { grid, queries, native } = await mount(rows, plain, ["v"], options);
      const before = queries.length + native();
      grid.toggleGroup(groupsOf(grid)[0]!.rowId);
      await settle();
      expect(shownIds(grid)).toEqual(["a", "c"]);
      expect(queries.length + native() - before).toBe(1);
      expect(native()).toBe(own);
      grid.destroy();
    }
  });

  it("the opening is refused where it needs the filter: by a click and by default", async () => {
    const { grid, sent, queries } = await mount(rows, contains, ["v"], { remote: true });
    const [x] = groupsOf(grid);
    expect(grid.toggleGroup(x!.rowId)).toMatchObject({ ok: false, error: { kind: "validation" } });
    const before = queries.length;
    grid.expandAllGroups();
    grid.setGroupExpansion([x!.rowId]);
    await settle();
    expect(groupsOf(grid).map(({ expanded }) => expanded)).toEqual([false, false]);
    expect(grid.getSnapshot().rows).toHaveLength(2);
    expect(queries).toHaveLength(before);
    expect(sent()).toEqual([]);
    grid.destroy();
  });

  it("the row says so", async () => {
    const { grid } = await mount(rows, contains, ["v"], { remote: true });
    expect(groupsOf(grid).map((row) => row.canExpand)).toEqual([false, false]);
    grid.destroy();
    const open = await mount(rows, contains, ["v"]);
    expect(groupsOf(open.grid).map((row) => row.canExpand)).toEqual([undefined, undefined]);
    open.grid.destroy();
  });

  it("is checked at each level of the path", async () => {
    const columns = [...contains, { id: "w", field: "w", type: "string" } as ColumnDef<Row>];
    const deep = rows.map((row) => ({ ...row, w: "1" }));
    const { grid, sent } = await mount(deep, columns, ["v", "w"]);
    grid.expandAllGroups();
    await settle();
    const inner = groupsOf(grid).find(({ group }) => group.level === 1)!;
    expect(toggleGroupSelection(grid, inner.rowId).ok).toBe(false);
    expect(shownIds(grid)).toEqual(["a", "b", "c"]);
    expect(sent()).toEqual([]);
    grid.destroy();
    // The other way round the outer group can be ticked.
    const turned = await mount(deep, columns, ["w", "v"]);
    expect(toggleGroupSelection(turned.grid, groupsOf(turned.grid)[0]!.rowId).ok).toBe(true);
    turned.grid.destroy();
  });

  it("a key that is an object, and an adapter that declares it", async () => {
    const custom = [idColumn, { id: "v", field: "v", type: "custom", groupable: true }];
    const objects = [
      { id: "a", v: { k: 1 } },
      { id: "b", v: { k: 1 } },
      { id: "c", v: { k: 2 } },
    ];
    const plain = [idColumn, { id: "v", field: "v", type: "string" }];
    const declared = { capabilities: { grouping: { enabled: true, pathIsFilter: false } } };
    for (const [data, columns, options, ids] of [
      [objects, custom, {}, ["a", "b"]],
      [rows, plain, declared, ["a", "c"]],
    ] as const) {
      const { grid, sent } = await mount(data, columns as never, ["v"], options);
      const [first] = groupsOf(grid);
      expect(first!.group.rowCount).toBe(2);
      expect(toggleGroupSelection(grid, first!.rowId).ok).toBe(false);
      grid.toggleGroup(first!.rowId);
      await settle();
      expect(shownIds(grid)).toEqual(ids);
      expect(sent()).toEqual([]);
      grid.destroy();
    }
  });

  it("a saved selection of it is not restored, and says so", async () => {
    const plain = [idColumn, { id: "v", field: "v", type: "string" }] as ColumnDef<Row>[];
    const source = await mount(rows, plain, ["v"], { sourceId: "one" });
    expect(toggleGroupSelection(source.grid, groupsOf(source.grid)[0]!.rowId).ok).toBe(true);
    source.grid.selectRows(["b"]);
    await settle();
    const { selection } = source.grid.getState();
    source.grid.destroy();
    // The same data where the group can be said: all of it is there again.
    const same = await mount(rows, plain, ["v"], { sourceId: "one" });
    same.grid.applyState({ selection }, { partial: true });
    await settle();
    expect((await selected(same.grid)).acts).toEqual(["a", "b", "c"]);
    same.grid.destroy();

    const { grid } = await mount(rows, contains, ["v"], { sourceId: "one" });
    const dropped: unknown[] = [];
    grid.events.selectionNarrowed.subscribe((event) => void dropped.push(event.dropped));
    grid.applyState({ selection }, { partial: true });
    await settle();
    expect(dropped).toEqual([["rules"]]);
    expect([...grid.getSelection().include.keys()]).toEqual(["b"]);
    expect(grid.getSelection().rules.size).toBe(0);
    grid.destroy();
  });
});

describe("T-GK-05 what was saved before 2026-12-28", () => {
  const columns = [
    idColumn,
    { id: "d", field: "d", type: "date", timeZone: "Europe/Lisbon" },
    { id: "n", field: "n", type: "currency", groupable: true },
    { id: "s", field: "s", type: "string", filterValue: (row: Row) => String(row.s).toLowerCase() },
  ] as unknown as ColumnDef<Row>[];
  const moment = "2026-03-05T10:00:00.000Z";
  const rows: Row[] = [
    { id: "a", d: "2026-03-05", n: "1.00", s: "A|b" },
    { id: "b", d: at(moment), n: 1n, s: "a|B" },
    { id: "c", d: "2026-03-06", n: "2.50", s: "C" },
  ];
  const ids: readonly [string, string, readonly string[]][] = [
    ["d", 'group:d:string:"2026-03-05"', ["a"]],
    ["d", `group:d:date:${moment}`, ["b"]],
    ["n", 'group:n:string:"1.00"', ["a", "b"]],
    ["n", "group:n:bigint:1", ["a", "b"]],
    ["s", 'group:s:string:"a|B"', ["a", "b"]],
  ];

  for (const [field, id, want] of ids) {
    it(`an open group ${id} is open, from the state, a call and a click`, async () => {
      const groupBy = [{ field }] as never;
      const first = await mount(rows, columns, [], {
        grid: { initialState: { groupBy, expandedGroups: [id] } as never },
      });
      expect(shownIds(first.grid)).toEqual(want);
      const now = groupsOf(first.grid).find(({ expanded }) => expanded)!.rowId;
      expect(first.grid.getState().expandedGroups).toEqual([now]);
      // The id of before closes it as well, and the one of now opens it.
      expect(first.grid.toggleGroup(id).ok).toBe(true);
      await settle();
      expect(shownIds(first.grid)).toEqual([]);
      expect(first.grid.getState().expandedGroups).toEqual([]);
      first.grid.setGroupExpansion([id]);
      await settle();
      expect(shownIds(first.grid)).toEqual(want);
      first.grid.destroy();
    });
  }

  it("an id waits for rows that come later, also below another group", async () => {
    const id = 'group:s:string:"A|b"|n:string:"1.00"';
    const { grid, memory } = await mount([], columns, [], {
      grid: {
        initialState: {
          groupBy: [{ field: "s" }, { field: "n" }],
          expandedGroups: ['group:s:string:"A|b"', id],
        } as never,
      },
    });
    memory.setData(rows);
    await settle();
    expect(shownIds(grid)).toEqual(["a", "b"]);
    grid.destroy();
  });

  it("an id that is of no group in memory stays as it is", () => {
    const memory = new InMemoryAdapter<Row>({ rows, columns, getRowId: (row) => row.id });
    for (const id of [
      "own-id",
      "group:",
      'group:gone:string:"x"',
      "group:d:symbol:x#1",
      "group:d:string:{",
      'group:s:string:"nobody"',
    ]) {
      expect(memory.readGroupId(id)).toBe(id);
    }
  });

  it("a ticked group is ticked, and acts on the rows that it counts", async () => {
    for (const [field, value, want] of [
      ["d", "2026-03-05", ["a"]],
      ["d", at(moment), ["b"]],
      ["n", "1.00", ["a", "b"]],
      ["n", 1n, ["a", "b"]],
    ] as const) {
      const { grid } = await mount(rows, columns, [field], { sourceId: "one" });
      const path = encodePathKey([{ field, value }]);
      const rule = { path, mode: "all", count: want.length, dataVersion: 1 };
      const selection = {
        ...grid.getState().selection,
        version: 1,
        scope: {},
        source: "one",
        rules: [rule],
      };
      expect(grid.applyState({ selection } as never, { partial: true }).ok).toBe(true);
      await settle();
      expect(await selected(grid)).toEqual(only(want));
      const { rules } = grid.getSelection();
      const ticked = groupsOf(grid).filter(({ group }) => rules.has(pathKeyOf(group)));
      expect(ticked.map(({ group }) => group.rowCount)).toEqual([want.length]);
      grid.destroy();
    }
  });
});

describe("T-GK-06 the keys of a server", () => {
  it("go back exactly as they came, in the filter of an opening and of a tick", async () => {
    const columns = [
      idColumn,
      { id: "n", field: "n", type: "currency", groupable: true },
      { id: "d", field: "d", type: "date" },
    ] as unknown as ColumnDef<Row>[];
    const memory = new InMemoryAdapter<Row>({ rows: [], columns, getRowId: (row) => row.id });
    const keys = { n: "1.00", d: "2026-03-05" };
    const queries: Query<Row>[] = [];
    const adapter: Adapter<Row> = {
      columns,
      capabilities: memory.capabilities,
      async getRows(query) {
        queries.push(query);
        const field = query.groupBy?.[0]?.field as "n" | "d" | undefined;
        const row = { id: "a", ...keys };
        if (!field) return { ok: true, value: { kind: "flat", rows: [row], totalCount: 1 } };
        const key = keys[field];
        // What the user sees may be another text than the key.
        const group = {
          kind: "group" as const,
          id: `g-${field}`,
          level: 0,
          field: field as never,
          key: `shown ${key}`,
          path: [{ field: field as never, key }],
          rowCount: 1,
          aggregations: {},
        };
        return { ok: true, value: { kind: "grouped", groups: [group], groupCount: 1 } };
      },
    };
    const grid = createGrid<Row>({
      adapter,
      getRowId: (row) => row.id,
      selection: scopedSelection(),
    });
    grid.setGroupBy([{ field: "n" }, { field: "d" }] as never);
    grid.expandAllGroups();
    await settle();
    expect(shownIds(grid)).toEqual(["a"]);
    const inner = groupsOf(grid).at(-1)!;
    expect(inner.group.key).toBe("shown 2026-03-05");
    expect(toggleGroupSelection(grid, inner.rowId).ok).toBe(true);
    await settle();
    expect(equalities(queries.at(-1)!.filter)).toEqual(["1.00", "2026-03-05"]);
    await materialiseSelection(grid, { limit: 10 });
    expect(equalities(queries.at(-1)!.filter)).toEqual(["1.00", "2026-03-05"]);
    grid.destroy();
  });

  it("an undefined key is no value for a server: neither opened nor ticked", async () => {
    const columns = [idColumn, { id: "s", field: "s", type: "string" }] as ColumnDef<Row>[];
    const { grid, sent } = await mount([{ id: "a" }], columns, ["s"], { remote: true });
    const [none] = groupsOf(grid);
    expect(grid.toggleGroup(none!.rowId).ok).toBe(false);
    expect(toggleGroupSelection(grid, none!.rowId).ok).toBe(false);
    expect(sent()).toEqual([]);
    grid.destroy();
  });

  it("inline children that are out of date come again with their list, when no filter can ask for them", async () => {
    const columns = [
      idColumn,
      { id: "v", field: "v", type: "string", filterOperators: ["contains"] },
      { id: "note", field: "note", type: "string" },
    ] as unknown as ColumnDef<Row>[];
    let rows: Row[] = [{ id: "a", v: "x", note: "old" }];
    let observer: PatchObserver<Row> | undefined;
    const reads: Query<Row>[] = [];
    const memory = () =>
      new InMemoryAdapter<Row>({
        rows,
        columns,
        getRowId: (row) => row.id,
        groupChildren: "inline",
      });
    const adapter: Adapter<Row> = {
      columns,
      capabilities: memory().capabilities,
      getRows(query) {
        reads.push(query);
        return memory().getRows(query);
      },
      subscribe(next) {
        observer = next;
        return () => {};
      },
    };
    const grid = createGrid<Row>({ adapter, getRowId: (row) => row.id });
    grid.setGroupBy([{ field: "v" }] as never);
    await settle();
    rows = [{ id: "a", v: "x", note: "new" }];
    observer!.onPatches!([
      { kind: "cell-update", rowId: "a", field: "note", value: "new", previousValue: "old" },
    ]);
    await settle();
    const before = reads.length;
    expect(grid.toggleGroup(groupsOf(grid)[0]!.rowId).ok).toBe(true);
    await settle();
    expect(grid.getLoadedRows().map(({ note }) => note)).toEqual(["new"]);
    expect(reads.slice(before).map(({ groupBy }) => groupBy?.length)).toEqual([1]);
    expect(reads.flatMap(({ filter }) => equalities(filter))).toEqual([]);
    grid.destroy();
  });
});
