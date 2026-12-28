import { describe, expect, it } from "vitest";
import {
  createGrid,
  defaultInMemoryCapabilities,
  err,
  gridError,
  ok,
  type ColumnDef,
  type GetRowsResponse,
  type Query,
} from "@bmesh/core";
import { createManualScheduler } from "@bmesh/core/testing";
import {
  createVersionPinnedAdapter,
  isStaleVersionError,
  type VersionedGetRows,
} from "./version-pinning";

interface Row {
  id: string;
  v: number;
}

const columns: readonly ColumnDef<Row>[] = [
  { id: "id", field: "id", type: "string" },
  { id: "v", field: "v", type: "number" },
];

/**
 * A versioned source: `current` is the latest data version; versions older than `oldest` are
 * refused (the server no longer keeps them). Records the version every request asked for.
 */
const makeSource = (rowCount = 1_000) => {
  const source = {
    current: 1,
    oldest: 1,
    asked: [] as (number | undefined)[],
    queries: [] as Query<Row>[],
    gate: undefined as Promise<void> | undefined,
  };
  const getRows: VersionedGetRows<Row, number> = async (query, { version }) => {
    source.asked.push(version);
    source.queries.push(query);
    if (source.gate) await source.gate;
    const at = version ?? source.current;
    if (at < source.oldest) {
      return err(gridError("adapter", "version gone", { kind: "stale-version" }));
    }
    const range = query.range.kind === "offset" ? query.range : { offset: 0, limit: 50 };
    const rows: Row[] = [];
    for (let i = range.offset; i < Math.min(rowCount, range.offset + range.limit); i += 1) {
      rows.push({ id: `r${i}`, v: at });
    }
    const response: GetRowsResponse<Row> = { kind: "flat", rows, totalCount: rowCount };
    return ok({ response, version: at });
  };
  return { source, getRows };
};

const flush = async () => {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

describe("createVersionPinnedAdapter", () => {
  it("pins every later request to the first response's version", async () => {
    const { source, getRows } = makeSource();
    const adapter = createVersionPinnedAdapter({
      columns,
      capabilities: defaultInMemoryCapabilities(),
      getRows,
    });
    await adapter.getRows({ range: { kind: "offset", offset: 0, limit: 50 } });
    source.current = 2; // the data moves on
    const second = await adapter.getRows({ range: { kind: "offset", offset: 50, limit: 50 } });
    expect(source.asked).toEqual([undefined, 1]);
    expect(adapter.getPinState()).toEqual({ version: 1, stale: false });
    expect(second.ok && second.value.kind === "flat" && second.value.rows[0]?.v).toBe(1);
  });

  it("requests issued while the first read is in flight wait for its version", async () => {
    const { source, getRows } = makeSource();
    let open: () => void = () => {};
    source.gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const adapter = createVersionPinnedAdapter({
      columns,
      capabilities: defaultInMemoryCapabilities(),
      getRows,
    });
    const first = adapter.getRows({ range: { kind: "offset", offset: 0, limit: 50 } });
    const second = adapter.getRows({ range: { kind: "offset", offset: 50, limit: 50 } });
    await flush();
    expect(source.asked).toEqual([undefined]);
    source.gate = undefined;
    open();
    await Promise.all([first, second]);
    expect(source.asked).toEqual([undefined, 1]);
  });

  it("a refused version makes the adapter stale and stops reading at it", async () => {
    const { source, getRows } = makeSource();
    const adapter = createVersionPinnedAdapter({
      columns,
      capabilities: defaultInMemoryCapabilities(),
      getRows,
    });
    await adapter.getRows({ range: { kind: "offset", offset: 0, limit: 50 } });
    source.current = 3;
    source.oldest = 3;
    const refused = await adapter.getRows({ range: { kind: "offset", offset: 50, limit: 50 } });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(isStaleVersionError(refused.error)).toBe(true);
    expect(adapter.getPinState()).toEqual({ version: 1, stale: true });

    const asked = source.asked.length;
    const again = await adapter.getRows({ range: { kind: "offset", offset: 100, limit: 50 } });
    expect(again.ok).toBe(false);
    expect(source.asked.length).toBe(asked); // no request at a refused version

    adapter.reset();
    const fresh = await adapter.getRows({ range: { kind: "offset", offset: 0, limit: 50 } });
    expect(fresh.ok).toBe(true);
    expect(adapter.getPinState()).toEqual({ version: 3, stale: false });
  });

  it("never mixes versions when the source answers with a different one", async () => {
    const { getRows } = makeSource();
    let answer = 1;
    const adapter = createVersionPinnedAdapter<Row, number>({
      columns,
      capabilities: defaultInMemoryCapabilities(),
      getRows: async (query, ctx) => {
        const result = await getRows(query, ctx);
        return result.ok ? ok({ ...result.value, version: answer }) : result;
      },
    });
    await adapter.getRows({ range: { kind: "offset", offset: 0, limit: 50 } });
    answer = 2;
    const mixed = await adapter.getRows({ range: { kind: "offset", offset: 50, limit: 50 } });
    expect(mixed.ok).toBe(false);
    if (!mixed.ok)
      expect(mixed.error.cause).toEqual({ kind: "stale-version", pinned: 1, actual: 2 });
    expect(adapter.getPinState().stale).toBe(true);
  });

  it("bound to a grid: scrolling keeps the pin, a new question reads the current version", async () => {
    const { source, getRows } = makeSource(10_000);
    const adapter = createVersionPinnedAdapter({
      columns,
      capabilities: defaultInMemoryCapabilities(),
      getRows,
    });
    const scheduler = createManualScheduler();
    const grid = createGrid<Row>({
      adapter,
      getRowId: (row) => row.id,
      scheduler,
      filterDebounceMs: 0,
      initialViewport: { containerHeight: 320, containerWidth: 800, rowHeight: 32 },
    });
    const unbind = adapter.bindGrid(grid);
    const settle = async () => {
      for (let i = 0; i < 6; i += 1) {
        scheduler.tick();
        scheduler.advance(0);
        await flush();
      }
    };
    await settle();
    source.current = 2;
    grid.setViewport({ scrollTop: 3_000 * 32 });
    await settle();
    expect(source.asked.length).toBeGreaterThan(1);
    expect(source.asked.slice(1).every((version) => version === 1)).toBe(true);

    const before = source.asked.length;
    grid.setSort([{ field: "v", direction: "desc" }]);
    await settle();
    expect(source.asked[before]).toBeUndefined(); // new question → current version
    expect(adapter.getPinState().version).toBe(2);
    unbind();
    grid.destroy();
  });
});

describe("createVersionPinnedAdapter takes the whole contract", () => {
  const range = { kind: "offset", offset: 0, limit: 50 } as const;

  it("reads the children of a group at the pinned version", async () => {
    const { source, getRows } = makeSource();
    const reasons: unknown[] = [];
    const adapter = createVersionPinnedAdapter<Row, number>({
      columns,
      getRows: (query, ctx) => {
        reasons.push(ctx.reason?.kind);
        return getRows(query, ctx);
      },
      getGroupChildren: (request, ctx) => {
        reasons.push(ctx.reason?.kind);
        return getRows(request.query, ctx);
      },
    });
    await adapter.getRows({ range }, { reason: { kind: "initial" } });
    source.current = 2;
    const children = await adapter.getGroupChildren!({
      query: { range },
      path: [],
      range,
      reason: { kind: "group-expand", pathKey: "" as never },
    });
    expect(source.asked).toEqual([undefined, 1]);
    expect(reasons).toEqual(["initial", "group-expand"]);
    expect(children.ok && children.value.kind).toBe("flat");

    source.oldest = 2;
    const refused = await adapter.getGroupChildren!({ query: { range }, path: [], range });
    expect(!refused.ok && isStaleVersionError(refused.error)).toBe(true);
    expect(adapter.getPinState().stale).toBe(true);
  });

  it("refuses the other reads of a stale pin, but not an export", async () => {
    const { source, getRows } = makeSource();
    const called: string[] = [];
    const say = <TValue>(name: string, value: TValue) => {
      called.push(name);
      return ok(value);
    };
    const adapter = createVersionPinnedAdapter<Row, number>({
      columns,
      getRows,
      getRowIds: async () => say("getRowIds", []),
      countSelection: async () => say("countSelection", 1),
      summariseSelection: async () =>
        say("summariseSelection", {
          count: 1,
          precision: "exact" as const,
          hiddenCount: undefined,
          byDimension: [],
          source: "adapter" as const,
        }),
      matches: async () => say("matches", new Set<string>()),
      getChildren: async () => say("getChildren", []),
      exportRows: async () => say("exportRows", "csv"),
    });
    const { signal } = new AbortController();
    const filter = { kind: "false" } as const;
    const readAll = () =>
      Promise.all([
        adapter.getRowIds!({ query: { range }, range, signal }),
        adapter.countSelection!({ filter, signal }),
        adapter.summariseSelection!({ filter, dimensions: [], signal }),
        adapter.matches!({ query: {}, ids: [], signal }),
        adapter.getChildren!("r0", { signal }),
      ]);
    await adapter.getRows({ range });
    source.oldest = 2;
    source.current = 2;
    await adapter.getRows({ range });
    expect(adapter.getPinState().stale).toBe(true);
    for (const result of await readAll()) {
      expect(!result.ok && isStaleVersionError(result.error)).toBe(true);
    }
    expect(called).toEqual([]);
    expect((await adapter.exportRows!({ scope: "all-filtered", format: "csv" })).ok).toBe(true);
    adapter.reset();
    expect((await readAll()).every((result) => result.ok)).toBe(true);
    expect(called).toHaveLength(6);
  });

  it("passes on the other members, and only those given", () => {
    const { getRows } = makeSource();
    const bare = createVersionPinnedAdapter({ columns, getRows });
    expect(bare.capabilities.sorting.enabled).toBe(false);
    expect(bare.getGroupChildren).toBeUndefined();
    expect(bare.getRowIds).toBeUndefined();
    const full = createVersionPinnedAdapter({
      columns,
      getRows,
      sourceId: "orders",
      getRowIds: async () => ok([]),
      normaliseGroupKey: (_field, value) => value,
    });
    expect(full.sourceId).toBe("orders");
    expect(full.getRowIds).toBeDefined();
    expect(full.normaliseGroupKey).toBeDefined();
  });
});
