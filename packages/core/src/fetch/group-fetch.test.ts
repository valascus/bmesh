/**
 * Phase P4 stream (a2): grouped views on the paged group tree (§7.2, §8.5; INV-3, INV-4, INV-15,
 * INV-16, INV-19, INV-24; §9.4 E-32, E-41..E-46). Every scenario drives a real grid through the
 * fetch-determinism harness, so request counts are exact.
 */
import { describe, expect, it } from "vitest";
import type { Adapter, GetRowsResult } from "../adapter/adapter";
import { gridError } from "../adapter/errors";
import type { FetchHarness } from "./fetch-determinism.harness";
import { encodePathKey } from "../group-tree/path-key";
import { createRequestScheduler } from "./request-scheduler";
import {
  type Row,
  ROW_PX,
  pad,
  makeRows,
  memory,
  regionId,
  accountId,
  type Gate,
  overNetwork,
  stateOf,
  mount,
  answer,
  goTo,
  kinds,
  ids,
  ranges,
  rowsOnly,
  show,
  swappable,
  R,
} from "./group-fetch.harness";
import { open, type Item } from "./soak.harness";
import { internalOf } from "../grid/internal-grid-api";

const down = gridError("adapter", "down");

describe.each([
  { name: "in-memory adapter", network: undefined, wrap: (a: Adapter<Row>) => a },
  { name: "adapter with latency", network: {} as Gate, wrap: (a: Adapter<Row>) => a },
  { name: "getRows-only adapter with latency", network: {} as Gate, wrap: rowsOnly },
])("grouped views, $name", ({ network, wrap }) => {
  const options = network ? { network } : {};

  it("T-GT-01 pages a group of 12,000 rows and reaches the last one (INV-4)", async () => {
    const h = await mount(wrap(memory(makeRows(3, (g) => (g === 1 ? 12_000 : 2)))), options);
    h.adapter.resetCalls();
    h.grid.toggleGroup(regionId(1));
    await answer(h);
    expect(ranges(h)).toEqual(["0+100"]);
    expect(h.adapter.calls[0]!.reason).toMatchObject({ kind: "group-expand" });
    expect(h.grid.getSnapshot().scrollHeight).toBe((3 + 12_000) * ROW_PX);

    h.adapter.resetCalls();
    await goTo(h, 12_003 - 20);
    expect(ids(h).slice(-2)).toEqual(["1-11999", regionId(2)]);
    expect(kinds(h)).not.toContain("placeholder");
    expect(h.grid.getRenderRow("1-11999")).toMatchObject({ posInSet: 12_000, setSize: 12_000 });
    // The window, not the 11,900 rows in between.
    expect(ranges(h)).toEqual(["11900+100"]);
    expect(h.adapter.calls[0]!.reason).toMatchObject({ kind: "group-window" });
    h.destroy();
  });

  it("T-GT-01 pages child groups and their rows at every level", async () => {
    const state = stateOf({ groupBy: [{ field: "region" }, { field: "account" }] });
    const h = await mount(wrap(memory(makeRows(2, 1_200))), { ...options, initialState: state });
    h.grid.toggleGroup(regionId(0));
    await answer(h);
    expect(ids(h).slice(0, 3)).toEqual([regionId(0), accountId(0, 0), accountId(0, 1)]);
    await goTo(h, 1_202);
    expect(ids(h).slice(-2)).toEqual([accountId(0, 1_199), regionId(1)]);
    h.grid.toggleGroup(accountId(0, 1_199));
    await answer(h);
    expect(ids(h).slice(-3)).toEqual([accountId(0, 1_199), "0-1199", regionId(1)]);
    expect(h.grid.getRenderRow("0-1199")).toMatchObject({ level: 2, posInSet: 1, setSize: 1 });
    h.destroy();
  });

  it("T-GT-15 expand-all over 5,000 groups loads the window only, and closed groups stay closed", async () => {
    const h = await mount(wrap(memory(makeRows(5_000, 4))), options);
    h.adapter.resetCalls();
    expect(h.grid.expandAllGroups().ok).toBe(true);
    await answer(h);
    // 20 visible rows + 50 of fetch overscan at 5 rows per group.
    expect(h.adapter.calls.length).toBeLessThanOrEqual(24);
    expect(ids(h).slice(0, 6)).toEqual([regionId(0), "0-0", "0-1", "0-2", "0-3", regionId(1)]);
    expect(h.grid.getState()).toMatchObject({
      expandedGroups: [],
      expansionDefaults: ["expanded"],
      collapsedGroups: [],
    });

    h.grid.toggleGroup(regionId(1));
    const closed = (): void => {
      expect(ids(h).slice(4, 8)).toEqual(["0-3", regionId(1), regionId(2), "2-0"]);
    };
    await answer(h);
    closed();
    h.grid.refresh({ mode: "reset" });
    await answer(h);
    closed();
    // Far enough for the first blocks to leave the cache (100 blocks).
    for (let i = 1; i <= 12; i += 1) await goTo(h, i * 1_500);
    await goTo(h, 0);
    closed();
    expect(h.grid.getState().collapsedGroups).toEqual([regionId(1)]);

    h.grid.setGroupBy([{ field: "account" }]);
    await answer(h);
    expect(new Set(kinds(h))).toEqual(new Set(["group"]));
    expect(h.grid.getState()).not.toHaveProperty("expansionDefaults");
    h.destroy();
  });

  it("refresh keeps grouped rows on screen and reloads the window first (D-P3-6, E-25)", async () => {
    const h = await mount(wrap(memory(makeRows(40, 200))), options);
    for (const g of [0, 30]) {
      const index = h.grid.getSnapshot().rows.length && g === 0 ? 0 : 200 + g;
      await goTo(h, index);
      h.grid.toggleGroup(regionId(g));
      await answer(h);
    }
    await goTo(h, 0);
    const before = ids(h);
    h.adapter.resetCalls();
    const seen: string[][] = [];
    const stop = h.grid.subscribe(() => seen.push(kinds(h)));
    h.grid.refresh();
    await answer(h);
    stop();
    expect(ids(h)).toEqual(before);
    for (const rows of seen) {
      expect(rows.length).toBe(before.length);
      expect(rows).not.toContain("placeholder");
    }
    expect(h.grid.getSnapshot().queryState.kind).toBe("success");
    // The group list and the open group on screen; group 30 waits until it is scrolled to.
    expect(h.adapter.calls.map((c) => c.reason?.kind)).toEqual(["refresh", "refresh"]);
    h.adapter.resetCalls();
    await goTo(h, 235);
    expect(new Set(h.adapter.calls.map((c) => c.reason?.kind))).toEqual(
      new Set(["stale-revalidate"]),
    );
    h.destroy();
  });
});

describe("grouped requests", () => {
  // Selection seed 7270: the soak took the older size for a fault.
  it("E-25 a row that went without a word from a group out of view counts until the user gets there", async () => {
    const rows = Array.from({ length: 200 }, (_, i) => ({ region: i < 100 ? "R0" : "R1" }));
    const g = await open(rows, { groupBy: ["region"] });
    g.grid.expandAllGroups();
    await g.scroll(0);
    await g.scroll(180);
    g.server.rows = g.server.rows.filter((row) => row.id !== "r5");
    g.log.length = 0;
    g.grid.invalidate();
    await g.clock.run(1000);
    expect(new Set(g.log.map(({ path }) => path))).toEqual(new Set(["R1"]));
    expect(internalOf(g.grid)._displayRows().size()).toBe(202);
    await g.scroll(0);
    expect(internalOf(g.grid)._displayRows().size()).toBe(201);
    expect(g.problems()).toEqual([]);
  });

  it("T-GT-08 a failed child block waits for a retry and leaves the rest alone (INV-15, E-44)", async () => {
    const gate: Gate = { failWith: (path) => (path.length > 0 ? down : undefined) };
    const h = await mount(memory(makeRows(3, 5)), { network: gate });
    h.adapter.resetCalls();
    h.grid.toggleGroup(regionId(0));
    await answer(h);
    expect(h.adapter.calls).toHaveLength(1);
    expect(h.grid.getSnapshot().queryState).toMatchObject({ kind: "success", blockError: down });
    expect(ids(h).filter((id) => id.startsWith("group:"))).toEqual([0, 1, 2].map(regionId));
    expect(h.grid.getSnapshot().rows[1]).toMatchObject({ kind: "placeholder", state: "error" });

    // Neither time, scrolling nor collapsing asks again.
    h.grid.toggleGroup(regionId(0));
    h.grid.toggleGroup(regionId(0));
    h.grid.setViewport({ scrollTop: 1 });
    await answer(h, 10);
    expect(h.adapter.calls).toHaveLength(1);

    h.adapter.resetCalls();
    for (let i = 0; i < 3; i += 1) {
      h.grid.retry();
      await answer(h);
    }
    expect(h.adapter.calls.map((c) => c.reason?.kind)).toEqual(["retry", "retry", "retry"]);
    gate.failWith = undefined;
    h.grid.retry();
    await answer(h);
    expect(h.grid.getSnapshot().queryState).not.toHaveProperty("blockError");
    expect(kinds(h)).toEqual(["group", "data", "data", "data", "data", "data", "group", "group"]);
    h.destroy();
  });

  it("T-GT-09 loading slots are keyed placeholders, and focus follows the row that lands (E-45)", async () => {
    const h = await mount(memory(makeRows(2, 5)), { network: {} });
    h.grid.toggleGroup(regionId(0));
    await h.settle();
    const placeholders = h.grid.getSnapshot().rows.filter((r) => r.kind === "placeholder");
    expect(placeholders).toHaveLength(5);
    expect(new Set(placeholders.map((r) => r.rowId.replace(/^.*#/, "")))).toEqual(
      new Set(["0", "1", "2", "3", "4"]),
    );
    const third = placeholders[2]!.rowId;
    expect(h.grid.getRow(third)).toBeUndefined();
    expect(h.grid.getLoadedRowIds()).toEqual([]);
    h.grid.focusCell(third, "n");
    await answer(h);
    expect(h.grid.getSnapshot().focusedCell).toEqual({ rowId: "0-2", columnId: "n" });
    h.destroy();
  });

  it("T-GT-09 drops the answer of a query that is gone (INV-3)", async () => {
    const h = await mount(memory(makeRows(2, 5)), { network: { ignoresAbort: true } });
    h.grid.toggleGroup(regionId(0));
    await h.settle();
    h.grid.setGroupBy([{ field: "account" }]);
    await answer(h);
    expect(kinds(h)).toEqual(Array.from({ length: 5 }, () => "group"));
    expect(h.grid.getState().expandedGroups).toEqual([]);
    h.destroy();
  });

  it("T-GT-16 a collapse drops the queued request and keeps the running one (E-46)", async () => {
    const h = await mount(memory(makeRows(3, 5)), {
      network: {},
      requestScheduler: createRequestScheduler({ maxConcurrent: 1 }),
    });
    h.adapter.resetCalls();
    h.grid.toggleGroup(regionId(0));
    await h.settle(); // running
    h.grid.toggleGroup(regionId(1)); // queued behind it
    h.grid.toggleGroup(regionId(0));
    h.grid.toggleGroup(regionId(1));
    await answer(h);
    expect(h.adapter.calls).toHaveLength(1);
    expect(kinds(h)).toEqual(["group", "group", "group"]);
    // The answer was cached: opening the group again is synchronous and free.
    h.grid.toggleGroup(regionId(0));
    expect(ids(h).slice(0, 3)).toEqual([regionId(0), "0-0", "0-1"]);
    await answer(h);
    expect(h.adapter.calls).toHaveLength(1);
    h.destroy();
  });

  it("T-VZ-11 rows inserted above the viewport keep the first visible row in place (INV-24)", async () => {
    const h = await mount(memory(makeRows(200, 7)), { network: {}, detailRows: true });
    h.grid.toggleGroup(regionId(0));
    await answer(h);
    await goTo(h, 60);
    const topRow = (): { id: string | undefined; delta: number } => {
      const s = h.grid.getSnapshot();
      for (let i = 0; i < s.rows.length; i += 1) {
        const top = s.rowsStartOffset! + s.renderRowMetrics!.offsets[i]!;
        if (top >= s.viewport.scrollTop) {
          return { id: s.rowIdByIndex[i], delta: top - s.viewport.scrollTop };
        }
      }
      return { id: undefined, delta: 0 };
    };
    h.grid.setViewport({ scrollTop: 60 * ROW_PX + 10 });
    await answer(h);
    const before = topRow();
    expect(before).toEqual({ id: regionId(54), delta: ROW_PX - 10 });
    const block = h.grid.getRenderRow("0-3");

    // A detail row, a group and its loaded rows all appear above the viewport.
    h.grid.toggleDetail("0-3");
    expect(topRow()).toEqual(before);
    h.grid.toggleGroup(regionId(2));
    await answer(h);
    expect(h.grid.getRow("2-6")).toBeDefined();
    expect(topRow()).toEqual(before);
    h.grid.toggleGroup(regionId(2));
    h.grid.toggleDetail("0-3");
    await answer(h);
    expect(topRow()).toEqual(before);
    expect(h.grid.getSnapshot().viewport.scrollTop).toBe(60 * ROW_PX + 10);
    expect(h.grid.getRenderRow("0-3")).toBe(block);
    h.destroy();
  });

  it("a stopped grid records expansions at every level and loads them on start (INV-2)", async () => {
    const state = stateOf({ groupBy: [{ field: "region" }, { field: "account" }] });
    const h = await mount(memory(makeRows(2, 3)), { network: {}, initialState: state });
    h.grid.stop();
    h.adapter.resetCalls();
    h.grid.setGroupExpansion([regionId(0), accountId(0, 1)]);
    await answer(h);
    expect(h.adapter.calls).toHaveLength(0);
    expect(h.grid.getRenderRow(regionId(0))).toMatchObject({ expanded: true });
    h.grid.start();
    await answer(h);
    expect(ids(h).slice(0, 5)).toEqual([
      regionId(0),
      accountId(0, 0),
      accountId(0, 1),
      "0-1",
      accountId(0, 2),
    ]);
    h.destroy();
  });

  it("a saved expand-all state restores its closed groups before they are loaded", async () => {
    const source = await mount(memory(makeRows(3, 2)));
    source.grid.expandAllGroups();
    source.grid.toggleGroup(regionId(1));
    const saved = source.grid.getState();
    source.destroy();
    const h = await mount(memory(makeRows(3, 2)), { initialState: saved });
    expect(ids(h)).toEqual([regionId(0), "0-0", "0-1", regionId(1), regionId(2), "2-0", "2-1"]);
    expect(h.grid.getState()).toEqual(saved);
    // The same state applied to a running grid, and the old form that has no defaults.
    h.grid.collapseAllGroups();
    expect(kinds(h)).toEqual(["group", "group", "group"]);
    expect(h.grid.applyState(saved).ok).toBe(true);
    await answer(h);
    expect(ids(h)).toHaveLength(7);
    expect(h.grid.applyState(stateOf({ expandedGroups: [regionId(2)] })).ok).toBe(true);
    await answer(h);
    expect(ids(h)).toEqual([regionId(0), regionId(1), regionId(2), "2-0", "2-1"]);
    h.destroy();
  });

  it("INV-19 a state brings its open groups along with another grouping", async () => {
    const byAccount = [{ field: "account" }] as const;
    const saved = stateOf({ expandedGroups: [regionId(1)] });
    const h = await mount(memory(makeRows(3, 2)), { initialState: stateOf({ groupBy: [] }) });
    expect(kinds(h)).not.toContain("group");
    const changes: unknown[] = [];
    h.grid.events.groupExpansionChange.subscribe((event) => changes.push(event.expandedGroups));
    const opened = [regionId(0), regionId(1), "1-0", "1-1", regionId(2)];
    // A whole state, and a patch that names both.
    for (const apply of [
      () => h.grid.applyState(saved),
      () =>
        h.grid.applyState(
          { groupBy: saved.groupBy, expandedGroups: [regionId(1)] },
          { partial: true },
        ),
    ]) {
      expect(apply().ok).toBe(true);
      await answer(h);
      expect(ids(h)).toEqual(opened);
      expect(h.grid.getState().expandedGroups).toEqual([regionId(1)]);
      expect(changes.at(-1)).toEqual([regionId(1)]);
      // A patch with another grouping alone: the open groups belong to the levels of before.
      expect(h.grid.applyState({ groupBy: byAccount }, { partial: true }).ok).toBe(true);
      await answer(h);
      expect(h.grid.getState().expandedGroups).toEqual([]);
    }
    h.destroy();
  });

  it("pages a cursor adapter's groups and rows in order", async () => {
    const h = await mount(memory(makeRows(130, 120), { pagination: "cursor" }));
    h.grid.toggleGroup(regionId(0));
    await answer(h);
    await goTo(h, 119);
    expect(ids(h)).toContain("0-119");
    await goTo(h, 249);
    expect(ids(h).at(-1)).toBe(regionId(129));
    expect(kinds(h)).not.toContain("placeholder");
    h.destroy();
  });

  it("pages groups and rows of an adapter that reports no totals", async () => {
    const source = memory(makeRows(120, 100));
    const h = await mount(
      memory(makeRows(120, 100), {
        capabilities: { ...source.capabilities, totalCount: "none" },
      }),
    );
    await goTo(h, 60);
    await goTo(h, 110);
    await goTo(h, 119);
    expect(ids(h).at(-1)).toBe(regionId(119));
    expect(kinds(h)).not.toContain("placeholder");
    h.destroy();
  });

  it("uses children sent inline without a request, and pages what they do not cover (INV-4)", async () => {
    const inner = memory(makeRows(2, 120), { groupChildren: "inline" });
    const h = await mount({
      ...rowsOnly(inner),
      async getRows(query, ctx) {
        const result = await inner.getRows(query, ctx);
        if (!result.ok || result.value.kind !== "grouped") return result;
        // Group 1 comes with its first 60 of 120 rows only.
        const groups = result.value.groups.map((g, i) =>
          i === 1 && g.children?.kind === "rows"
            ? { ...g, children: { ...g.children, rows: g.children.rows.slice(0, 60) } }
            : g,
        );
        return { ok: true, value: { ...result.value, groups } };
      },
    });
    h.adapter.resetCalls();
    h.grid.toggleGroup(regionId(0));
    expect(ids(h)[1]).toBe("0-0");
    await goTo(h, 115);
    expect(ids(h)).toContain("0-119");
    expect(h.adapter.calls).toHaveLength(0);
    h.grid.toggleGroup(regionId(1));
    await goTo(h, 241);
    expect(ids(h).at(-1)).toBe("1-119");
    expect(ranges(h).sort()).toEqual(["100+50", "50+50"]);
    h.destroy();
  });
});

describe("grouped requests, failure and timing (P3 review)", () => {
  it("a late answer of an aborted request does not touch the newer request of the block", async () => {
    const gate: Gate = { ignoresAbort: true };
    const h = await mount(memory(makeRows(3_000, 1)), { network: gate });
    // Leave block 40 while it loads, come back: a second request for the same block and epoch.
    const move = async (index: number): Promise<void> => {
      h.grid.setViewport({ scrollTop: index * ROW_PX });
      await h.settle();
    };
    h.scheduler.advance(200);
    await move(2_000);
    await h.advance(10);
    h.scheduler.advance(85);
    gate.failWith = () => down; // the first answer, due at 100 ms, fails
    h.adapter.resetCalls();
    await move(0);
    await move(2_000);
    expect(h.adapter.calls).toHaveLength(1);
    await h.advance(10); // the late failure
    gate.failWith = undefined;
    expect(h.grid.getSnapshot().queryState).not.toHaveProperty("blockError");
    await answer(h);
    expect(h.adapter.calls).toHaveLength(1);
    expect(ids(h)).toContain(regionId(2_010));
    expect(kinds(h)).not.toContain("placeholder");
    h.destroy();
  });

  it("a failure is judged against the window of its own query, adapter and run", async () => {
    const gate: Gate = {};
    const h = await mount(memory(makeRows(500, 3)), { network: gate });
    await goTo(h, 400);
    // Restarted before the group list was loaded again.
    gate.failWith = () => down;
    h.grid.stop();
    h.grid.setAdapter(overNetwork(memory(makeRows(500, 3)), () => h.scheduler, gate));
    h.grid.start();
    await answer(h);
    expect(h.grid.getSnapshot().queryState).toMatchObject({ kind: "error", error: down });

    gate.failWith = undefined;
    h.grid.retry();
    await answer(h);
    expect(h.grid.getSnapshot().queryState.kind).toBe("success");
    expect(kinds(h)).toContain("group");

    // A query change that fails keeps the old rows and offers the retry.
    gate.failWith = () => down;
    h.grid.setSort([{ field: "n", direction: "desc" }]);
    await answer(h);
    expect(h.grid.getSnapshot().queryState).toMatchObject({ kind: "refreshing", blockError: down });
    h.destroy();
  });

  it("a rejected request is an error the user can retry, not an endless loading state", async () => {
    const gate: Gate = { rejects: true };
    const h = await mount(memory(makeRows(3, 5)), { network: gate });
    expect(h.grid.getSnapshot().queryState).toMatchObject({
      kind: "error",
      error: { kind: "unknown" },
    });
    gate.rejects = false;
    h.grid.retry();
    await answer(h);
    gate.rejects = true;
    h.grid.toggleGroup(regionId(1));
    await answer(h);
    expect(h.grid.getSnapshot().queryState).toMatchObject({
      kind: "success",
      blockError: { kind: "unknown" },
    });
    gate.rejects = false;
    h.grid.retry();
    await answer(h);
    expect(ids(h)).toContain("1-4");
    h.destroy();
  });

  it("one failed block hides neither the rows of its group nor the groups around it", async () => {
    const gate: Gate = {
      failWith: (path, query) =>
        path.length > 0 && query.range.kind === "offset" && query.range.offset >= 50
          ? down
          : undefined,
    };
    const inner = memory(makeRows(2, 60));
    const h = await mount(
      {
        ...inner,
        capabilities: { ...inner.capabilities, maxPageSize: 50 },
        columns: inner.columns,
        getRows: inner.getRows.bind(inner),
        getGroupChildren: inner.getGroupChildren.bind(inner),
      },
      { network: gate },
    );
    h.grid.toggleGroup(regionId(0));
    await goTo(h, 42);
    expect(ids(h)).toContain("0-49");
    expect(ids(h)).toContain(regionId(1));
    expect(kinds(h).filter((kind) => kind === "placeholder")).toHaveLength(10);
    expect(h.grid.getSnapshot().queryState).toMatchObject({ kind: "success", blockError: down });
    h.destroy();
  });

  it("a refresh grows the group list and an open group from 0, and shrinks both", async () => {
    let inner = memory([]);
    const live: Adapter<Row> = {
      capabilities: inner.capabilities,
      columns: inner.columns,
      getRows: (query, ctx) => inner.getRows(query, ctx),
      getGroupChildren: (req) => inner.getGroupChildren(req),
    };
    const h = await mount(live, { network: {} });
    const refresh = async (rows: readonly Row[]): Promise<void> => {
      inner = memory(rows);
      h.grid.refresh();
      await answer(h);
    };
    expect(h.grid.getSnapshot().queryState.kind).toBe("success");
    expect(ids(h)).toEqual([]);

    await refresh(makeRows(2, 3));
    expect(ids(h)).toEqual([regionId(0), regionId(1)]);
    h.grid.toggleGroup(regionId(0));
    await answer(h);
    await refresh(makeRows(2, (g) => (g === 0 ? 400 : 3)));
    expect(h.grid.getSnapshot().scrollHeight).toBe(402 * ROW_PX);
    expect(kinds(h)).not.toContain("placeholder");

    // Shrunk while the viewport is deep inside the rows that go away.
    await goTo(h, 380);
    await refresh(makeRows(2, 3));
    expect(ids(h)).toEqual([regionId(0), "0-0", "0-1", "0-2", regionId(1)]);
    expect(h.grid.getSnapshot()).toMatchObject({ scrollHeight: 5 * ROW_PX, totalCount: 6 });
    expect(h.grid.getSnapshot().viewport.scrollTop).toBe(0);

    await refresh([]);
    expect(ids(h)).toEqual([]);
    expect(h.grid.getSnapshot().totalCount).toBeUndefined();
    // Emptied and back: the group is still open (INV-19).
    await refresh(makeRows(1, 2));
    expect(ids(h)).toEqual([regionId(0), "0-0", "0-1"]);
    h.destroy();
  });
});

describe("grouped requests, moving data and fast scrolls (P4 review)", () => {
  it("T-GT-17 stop() and start() while the group list loads ask for it again", async () => {
    const h = await mount(memory(makeRows(3, 2)), { network: {}, enabled: false });
    h.grid.start();
    await h.settle();
    h.grid.stop();
    await answer(h);
    h.grid.start();
    await answer(h);
    expect(show(h)).toBe([0, 1, 2].map(regionId).join(","));
    h.destroy();
  });

  it("T-GT-17 stop() and start() while the rows of a group load ask for them again", async () => {
    const h = await mount(memory(makeRows(3, 2)), { network: {} });
    h.grid.toggleGroup(regionId(0));
    await h.settle();
    h.grid.stop();
    await answer(h);
    h.grid.start();
    await answer(h, 10);
    expect(show(h)).toBe([regionId(0), "0-0", "0-1", regionId(1), regionId(2)].join(","));
    h.destroy();
  });

  it("T-GT-17 stop() and start() during a refresh finish the refresh", async () => {
    const s = swappable([R("a", 0, 1)]);
    const h = await mount(s.adapter, { network: {} });
    h.grid.toggleGroup(regionId(0));
    await answer(h);
    s.set([R("a", 0, 2)]);
    h.grid.refresh();
    await h.settle();
    h.grid.stop();
    await answer(h);
    h.grid.start();
    await answer(h, 8);
    expect(h.grid.getRow("a")).toMatchObject({ n: 2 });
    h.destroy();
  });

  it("T-GT-18 a row that moved to another group reads its new values", async () => {
    const s = swappable([R("a", 0, 1), R("b", 0, 1), R("c", 1, 1)]);
    const h = await mount(s.adapter, { network: {}, detailRows: true });
    h.grid.toggleGroup(regionId(0));
    h.grid.toggleGroup(regionId(1));
    await answer(h);
    h.grid.toggleGroup(regionId(0)); // closed: its rows stay cached
    await answer(h);
    s.set([R("a", 0, 1), R("b", 1, 2), R("c", 1, 1)]);
    h.grid.refresh();
    await answer(h);
    expect(show(h)).toBe([regionId(0), regionId(1), "b", "c"].join(","));
    expect(h.grid.getRow("b")).toMatchObject({ region: "R00001", n: 2 });
    expect(h.grid.getRenderRow("b")).toBeDefined();
    h.destroy();
  });

  it("T-GT-18 the detail row of a row that moved to another group opens", async () => {
    const s = swappable([R("a", 0, 1), R("b", 0, 1), R("c", 1, 1)]);
    const h = await mount(s.adapter, { network: {}, detailRows: true });
    h.grid.toggleGroup(regionId(0));
    h.grid.toggleGroup(regionId(1));
    await answer(h);
    h.grid.toggleGroup(regionId(0));
    s.set([R("a", 0, 1), R("b", 1, 2), R("c", 1, 1)]);
    h.grid.refresh();
    await answer(h);
    expect(h.grid.toggleDetail("b").ok).toBe(true);
    expect(kinds(h)).toEqual(["group", "group", "data", "detail", "data"]);
    h.destroy();
  });

  it("T-GT-19 a refresh never shows one row twice when it moves between open groups (D-P3-11)", async () => {
    const s = swappable([R("a", 0), R("b", 0), R("c", 1), R("d", 1)]);
    const h = await mount(s.adapter, { network: {} });
    h.grid.toggleGroup(regionId(0));
    h.grid.toggleGroup(regionId(1));
    await answer(h);
    const dup: string[] = [];
    h.grid.subscribe(() => {
      const list = ids(h);
      if (new Set(list).size !== list.length) dup.push(show(h));
    });
    s.set([R("a", 0), R("c", 0), R("b", 1), R("d", 1)]);
    h.grid.refresh();
    await answer(h);
    expect(dup).toEqual([]);
    h.destroy();
  });

  it("T-GT-19 a refresh never shows one row twice when rows shift between blocks (D-P3-11)", async () => {
    const rows = makeRows(1, 300);
    const s = swappable(rows, { capabilities: { maxPageSize: 50 } });
    const h = await mount(s.adapter, {
      network: {},
      requestScheduler: createRequestScheduler({ maxConcurrent: 1 }),
    });
    h.grid.toggleGroup(regionId(0));
    await answer(h, 10);
    await goTo(h, 41);
    await answer(h, 10);
    const dup: string[] = [];
    h.grid.subscribe(() => {
      const list = ids(h);
      if (new Set(list).size !== list.length) dup.push(show(h));
    });
    s.set(rows.slice(1));
    h.grid.refresh();
    await answer(h, 10);
    expect(dup).toEqual([]);
    h.destroy();
  });

  it("T-GT-20 a group inserted on the server between two pages leaves no slot loading for ever", async () => {
    const rows = makeRows(400, 1);
    const s = swappable(rows, { capabilities: { maxPageSize: 50 } });
    const h = await mount(s.adapter, { network: {}, prefetchRows: 0 });
    s.set([{ id: "new", region: "Q", account: "A", n: 0 }, ...rows]);
    await goTo(h, 35);
    await answer(h, 10);
    expect(kinds(h)).not.toContain("placeholder");
    h.destroy();
  });

  it("T-GT-20 the block that lost a group is read again once, and nothing is asked at rest", async () => {
    const rows = makeRows(400, 1);
    const s = swappable(rows, { capabilities: { maxPageSize: 50 } });
    const h = await mount(s.adapter, { network: {}, prefetchRows: 0 });
    s.set([{ id: "new", region: "Q", account: "A", n: 0 }, ...rows]);
    await goTo(h, 35);
    h.adapter.resetCalls();
    await goTo(h, 36);
    await goTo(h, 35);
    await answer(h, 20);
    expect({ asked: ranges(h), holes: ids(h).filter((id) => id.includes("#")) }).toEqual({
      asked: [],
      holes: [],
    });
    h.destroy();
  });

  it("T-GT-21 a jump to the end of an expanded group list asks a bounded number of times (E-42)", async () => {
    const rows: Row[] = [];
    for (let a = 0; a < 2_000; a += 1)
      for (let i = 0; i < 8; i += 1)
        rows.push({ id: `${a}-${i}`, region: "R", account: `A${pad(a)}`, n: i });
    const h = await mount(memory(rows), {
      network: {},
      blockCache: { maxBlocks: 12 },
      initialState: stateOf({ groupBy: [{ field: "region" }, { field: "account" }] }),
    });
    h.grid.expandAllGroups();
    await answer(h);
    h.adapter.resetCalls();
    h.scheduler.advance(200);
    h.grid.setViewport({ scrollTop: 17_000 * ROW_PX });
    await answer(h, 60);
    const first = h.adapter.calls.length;
    h.adapter.resetCalls();
    await answer(h, 60);
    expect({ first, afterwards: h.adapter.calls.length }).toEqual({
      first: expect.any(Number),
      afterwards: 0,
    });
    expect(first).toBeLessThan(20);
    expect(kinds(h)).not.toContain("placeholder");
    h.destroy();
  }, 60_000);

  it("T-GT-21 the same with the default cache: the requests end", async () => {
    const rows: Row[] = [];
    for (let a = 0; a < 8_000; a += 1)
      for (let i = 0; i < 6; i += 1)
        rows.push({ id: `${a}-${i}`, region: "R", account: `A${pad(a)}`, n: i });
    const h = await mount(memory(rows), {
      network: {},
      initialState: stateOf({ groupBy: [{ field: "region" }, { field: "account" }] }),
    });
    h.grid.expandAllGroups();
    await answer(h);
    h.scheduler.advance(200);
    h.grid.setViewport({ scrollTop: 55_000 * ROW_PX });
    await answer(h, 400);
    h.adapter.resetCalls();
    await answer(h, 50);
    expect(h.adapter.calls.map((c) => c.query.range).slice(0, 3)).toEqual([]);
    expect(kinds(h)).not.toContain("placeholder");
    h.destroy();
  }, 120_000);

  it.each([
    { from: 2, to: 4 },
    { from: 4, to: 2 },
  ])("T-GT-22 a refresh of inline children, $from to $to rows", async ({ from, to }) => {
    const rows = (n: number): Row[] => [
      ...Array.from({ length: n }, (_, i) => R(`a${i}`, 0)),
      R("z", 1),
    ];
    const s = swappable(rows(from), { groupChildren: "inline" });
    const h = await mount(rowsOnly(s.adapter));
    h.grid.toggleGroup(regionId(0));
    await answer(h);
    s.set(rows(to));
    h.grid.refresh();
    await answer(h, 8);
    expect(ids(h)).toEqual([
      regionId(0),
      ...Array.from({ length: to }, (_, i) => `a${i}`),
      regionId(1),
    ]);
    h.destroy();
  });

  it("T-GT-22 repeated refreshes of inline children keep up with the server", async () => {
    const rows = (n: number): Row[] => [
      ...Array.from({ length: n }, (_, i) => R(`a${i}`, 0)),
      R("z", 1),
    ];
    const s = swappable(rows(2), { groupChildren: "inline" });
    const h = await mount(rowsOnly(s.adapter));
    h.grid.toggleGroup(regionId(0));
    await answer(h);
    s.set(rows(4));
    for (let i = 0; i < 3; i += 1) {
      h.grid.refresh();
      await answer(h, 8);
    }
    expect(h.grid.getRenderRow(regionId(0))).toMatchObject({ group: { rowCount: 4 } });
    expect(show(h)).toBe([regionId(0), "a0", "a1", "a2", "a3", regionId(1)].join(","));
    h.destroy();
  });

  it("T-GT-23 rows that a group-update adds to an open group are loaded", async () => {
    let push: ((p: unknown) => void) | undefined;
    const s = swappable([R("a", 0), R("b", 1)]);
    const live: Adapter<Row> = {
      capabilities: s.adapter.capabilities,
      columns: s.adapter.columns,
      getRows: s.adapter.getRows,
      getGroupChildren: s.adapter.getGroupChildren!,
      subscribe: (o) => {
        push = (p) => o.onPatches?.([p as never]);
        return () => {};
      },
    };
    const h = await mount(live);
    h.grid.toggleGroup(regionId(0));
    await answer(h);
    s.set([R("a", 0), R("a2", 0), R("b", 1)]);
    push!({
      kind: "group-update",
      pathKey: encodePathKey([{ field: "region", value: `R${pad(0)}` }]),
      rowCount: 2,
    });
    await answer(h, 10);
    expect(show(h)).toBe([regionId(0), "a", "a2", regionId(1)].join(","));
    h.destroy();
  });

  it("T-GT-23 the count a group shows and the rows it opens to agree after a group-update", async () => {
    let push: ((p: unknown) => void) | undefined;
    const rows = makeRows(2_000, 1);
    const s = swappable(rows);
    const h = await mount(
      {
        capabilities: s.adapter.capabilities,
        columns: s.adapter.columns,
        getRows: s.adapter.getRows,
        getGroupChildren: s.adapter.getGroupChildren!,
        subscribe: (o) => {
          push = (p) => o.onPatches?.([p as never]);
          return () => {};
        },
      },
      { blockCache: { maxBlocks: 6 } },
    );
    h.grid.toggleGroup(regionId(0));
    await answer(h);
    h.grid.toggleGroup(regionId(0));
    s.set([{ id: "0-x", region: `R${pad(0)}`, account: "A", n: 9 }, ...rows]);
    push!({
      kind: "group-update",
      pathKey: encodePathKey([{ field: "region", value: `R${pad(0)}` }]),
      rowCount: 2,
    });
    await answer(h);
    h.grid.toggleGroup(regionId(0));
    await answer(h);
    expect(h.grid.getRenderRow(regionId(0))).toMatchObject({ group: { rowCount: 2 } });
    expect(ids(h).slice(0, 4)).toEqual([regionId(0), "0-x", "0-0", regionId(1)]);
    h.destroy();
  });

  it("T-GT-24 a cursor group loads a block whose predecessor is still cached", async () => {
    const h = await mount(memory(makeRows(1, 3_000), { pagination: "cursor" }), {
      blockCache: { maxBlocks: 6 },
    });
    h.grid.toggleGroup(regionId(0));
    await answer(h);
    h.grid.focusCell("0-3", "n"); // keeps block 0 (INV-8)
    for (let i = 0; i <= 900; i += 40) await goTo(h, i);
    await goTo(h, 60);
    h.adapter.resetCalls();
    await answer(h, 20);
    expect({ requests: ranges(h), ids: ids(h).filter((id) => id.includes("#")) }).toEqual({
      requests: [],
      ids: [],
    });
    h.destroy();
  });

  it("T-GT-24 small scrolls do not restart a cursor walk", async () => {
    const h = await mount(memory(makeRows(1_300, 1), { pagination: "cursor" }), {
      network: {},
      maxRowsPerRequest: 50,
    });
    h.adapter.resetCalls();
    h.scheduler.advance(200);
    h.grid.setViewport({ scrollTop: 600 * ROW_PX });
    await h.settle();
    for (let i = 1; i <= 100; i += 1) {
      await h.advance(20);
      h.grid.setViewport({ scrollTop: 600 * ROW_PX + (i % 2) });
      await h.settle();
    }
    const cursors = h.adapter.calls.map((c) => JSON.stringify(c.query.range));
    expect(cursors.length).toBe(new Set(cursors).size);
    h.destroy();
  });

  it("T-GT-25 a sort right after a fast scroll is fetched at once, with its own reason", async () => {
    const h = await mount(memory(makeRows(3_000, 1)), { network: {} });
    h.scheduler.advance(200);
    h.grid.setViewport({ scrollTop: 100 * ROW_PX });
    await h.settle();
    h.scheduler.advance(16);
    h.grid.setViewport({ scrollTop: 1_000 * ROW_PX });
    await h.settle();
    h.adapter.resetCalls();
    h.grid.setSort([{ field: "n", direction: "desc" }]);
    await answer(h, 8);
    expect(h.adapter.calls.map((c) => c.reason?.kind)).toContain("query-changed");
    h.destroy();
  });

  it("T-GT-25 refresh() right after a fast scroll is fetched at once, with its own reason", async () => {
    const h = await mount(memory(makeRows(3_000, 1)), { network: {} });
    h.scheduler.advance(200);
    h.grid.setViewport({ scrollTop: 100 * ROW_PX });
    await h.settle();
    h.scheduler.advance(16);
    h.grid.setViewport({ scrollTop: 1_000 * ROW_PX });
    await h.settle();
    await answer(h, 0);
    h.adapter.resetCalls();
    h.grid.refresh();
    await answer(h, 8);
    expect(h.adapter.calls.map((c) => c.reason?.kind)).toContain("refresh");
    h.destroy();
  });

  it("T-GT-25 a reply landing during a fling requests nothing for the rows passing by", async () => {
    const h = await mount(memory(makeRows(5_000, 1)), { network: {} });
    h.scheduler.advance(200);
    h.grid.setViewport({ scrollTop: 100 * ROW_PX });
    await h.settle();
    h.adapter.resetCalls();
    for (let i = 1; i <= 20; i += 1) {
      h.scheduler.advance(16);
      h.grid.setViewport({ scrollTop: (100 + i * 200) * ROW_PX });
      await h.settle();
    }
    expect(h.adapter.calls.map((c) => c.query.range)).toEqual([]);
    h.destroy();
  });

  it("T-GT-26 posinset and setsize skip groups the server lists with no rows (INV-16)", async () => {
    const inner = memory(makeRows(4, 1));
    const h = await mount({
      capabilities: inner.capabilities,
      columns: inner.columns,
      getRows: async (q) => {
        const r = await inner.getRows(q);
        return r.ok && r.value.kind === "grouped"
          ? {
              ok: true,
              value: {
                ...r.value,
                groups: r.value.groups.map((g, i) => (i < 2 ? { ...g, rowCount: 0 } : g)),
              },
            }
          : r;
      },
    });
    expect(
      h.grid.getSnapshot().rows.map((r) => (r.kind === "group" ? [r.posInSet, r.setSize] : [])),
    ).toEqual([
      [1, 2],
      [2, 2],
    ]);
    h.destroy();
  });

  it("T-GT-27 a groupBy change keeps the saved expansion of ids that contain a bar (INV-19)", async () => {
    const inner = memory(makeRows(2, 2));
    const rename = (r: GetRowsResult<Row>): GetRowsResult<Row> =>
      r.ok && r.value.kind === "grouped"
        ? {
            ok: true,
            value: {
              ...r.value,
              groups: r.value.groups.map((g) => ({ ...g, id: `desk|${String(g.key)}` })),
            },
          }
        : r;
    const h = await mount(
      {
        capabilities: inner.capabilities,
        columns: inner.columns,
        getRows: async (q) => rename(await inner.getRows(q)),
        getGroupChildren: async (q) => rename(await inner.getGroupChildren(q)),
      },
      { initialState: stateOf({ groupBy: [{ field: "region" }, { field: "account" }] }) },
    );
    const id = `desk|R${pad(0)}`;
    h.grid.toggleGroup(id);
    await answer(h);
    h.grid.setGroupBy([{ field: "region" }, { field: "n" }]);
    await answer(h);
    expect(h.grid.getRenderRow(id)).toMatchObject({ expanded: true });
    expect(h.grid.getState().expandedGroups).toEqual([id]);
    h.destroy();
  });

  it("T-GT-28 the loading row of a group takes no focus, and the focus stays on its group (§8.20)", async () => {
    const inner = memory(makeRows(2, 2));
    const noCount = (r: GetRowsResult<Row>): GetRowsResult<Row> =>
      r.ok && r.value.kind === "grouped"
        ? {
            ok: true,
            value: { ...r.value, groups: r.value.groups.map(({ childCount: _, ...g }) => g) },
          }
        : r;
    const h = await mount(
      {
        capabilities: inner.capabilities,
        columns: inner.columns,
        getRows: async (q) => noCount(await inner.getRows(q)),
      },
      {
        network: {},
        initialState: stateOf({ groupBy: [{ field: "region" }, { field: "account" }] }),
      },
    );
    h.grid.toggleGroup(regionId(0));
    await h.settle();
    const loading = h.grid.getSnapshot().rows[1]!;
    expect(loading.kind).toBe("placeholder");
    // It stands for a number of children nobody knows yet, not for a slot that a row will take
    // (E-45), and §8.20 skips skeleton rows.
    h.grid.focusCell(regionId(0), "n");
    expect(h.grid.focusCell(loading.rowId, "n")).toMatchObject({ ok: false });
    await answer(h);
    expect(h.grid.getSnapshot().focusedCell?.rowId).toBe(regionId(0));
    expect(h.grid.focusCell(accountId(0, 0), "n")).toMatchObject({ ok: true });
    h.destroy();
  });

  it("T-GT-20 a second insert after a scroll is found again", async () => {
    let rows = makeRows(600, 1);
    const s = swappable(rows, { capabilities: { maxPageSize: 50 } });
    const h = await mount(s.adapter, { network: {}, prefetchRows: 0 });
    for (let i = 0; i < 4; i += 1) {
      rows = [{ id: `new${i}`, region: `Q${i}`, account: "A", n: 0 }, ...rows];
      s.set(rows);
      await goTo(h, 35 + 50 * i);
      await answer(h, 10);
      expect(kinds(h), `insert ${i}`).not.toContain("placeholder");
    }
    h.adapter.resetCalls();
    await answer(h, 20);
    expect(h.adapter.calls).toEqual([]);
    h.destroy();
  });

  it("T-GT-21 jumps over groups of every size at three levels settle in a few requests", async () => {
    const rows: Row[] = [];
    for (let a = 0; a < 1_500; a += 1)
      for (let i = 0; i < 1 + ((a * 7919) % 23); i += 1)
        rows.push({ id: `${a}-${i}`, region: `R${a % 2}`, account: `A${pad(a)}`, n: i % 3 });
    const h = await mount(memory(rows), {
      network: {},
      blockCache: { maxBlocks: 12 },
      initialState: stateOf({
        groupBy: [{ field: "region" }, { field: "account" }, { field: "n" }],
      }),
    });
    h.grid.expandAllGroups();
    await answer(h, 10);
    for (const index of [9_000, 21_000, 300, 15_000]) {
      h.adapter.resetCalls();
      await goTo(h, index);
      await answer(h, 40);
      expect(h.adapter.calls.length, `jump to ${index}`).toBeLessThan(80);
      h.adapter.resetCalls();
      await answer(h, 10);
      expect(h.adapter.calls, `at rest at ${index}`).toEqual([]);
      expect(kinds(h), `at ${index}`).not.toContain("placeholder");
    }
    h.destroy();
  }, 60_000);

  it("T-GT-22 inline children follow a refresh() faster than the server", async () => {
    const rows = (n: number): Row[] => Array.from({ length: n }, (_, i) => R(`a${i}`, 0));
    const s = swappable(rows(2), { groupChildren: "inline" });
    const h = await mount(rowsOnly(s.adapter), { network: {} });
    h.grid.toggleGroup(regionId(0));
    await answer(h);
    s.set(rows(4));
    for (let i = 0; i < 20; i += 1) {
      h.grid.refresh();
      await h.advance(50);
    }
    expect(show(h)).toBe([regionId(0), "a0", "a1", "a2", "a3"].join(","));
    h.destroy();
  });

  it("random moves, scrolls, toggles, refreshes and failures always settle on the server's rows", async () => {
    for (let seed = 1; seed <= 6; seed += 1) {
      let state = seed;
      const random = (n: number): number => {
        state = (state * 1664525 + 1013904223) % 4294967296;
        return Math.floor((state / 4294967296) * n);
      };
      const cursor = seed % 4 === 0;
      let rows = makeRows(60, (g) => (g % 5 === 0 ? 120 : 1 + (g % 7)));
      const s = swappable(rows, {
        ...(cursor ? { pagination: "cursor" as const } : {}),
        ...(seed % 3 === 0 ? { groupChildren: "inline" as const } : {}),
        ...(seed % 2 === 0 ? { capabilities: { maxPageSize: 50 } } : {}),
      });
      let push: ((p: unknown) => void) | undefined;
      let invalidate: (() => void) | undefined;
      let failing = false;
      const h = await mount(
        {
          ...s.adapter,
          capabilities: s.adapter.capabilities,
          subscribe: (o) => {
            push = (p) => o.onPatches?.([p as never]);
            invalidate = () => o.onInvalidate?.("changed");
            return () => {};
          },
        },
        {
          network: {
            failWith: () => (failing ? down : undefined),
            ignoresAbort: seed % 2 === 0,
          },
          blockCache: { maxBlocks: 10 },
          detailRows: true,
        },
      );
      const label = `seed ${seed}`;
      const problems: string[] = [];
      h.grid.diagnostics.subscribeWarnings((w) => {
        if (w.kind === "duplicate-fetch") problems.push(w.kind);
      });
      h.grid.subscribe(() => {
        const shown = ids(h);
        if (new Set(shown).size !== shown.length) problems.push("repeated");
      });
      let next = 0;
      for (let step = 0; step < 80; step += 1) {
        const op = random(12);
        const row = rows[random(rows.length)]!;
        const at = random(rows.length);
        if (op <= 2) h.grid.setViewport({ scrollTop: random(400) * ROW_PX });
        else if (op === 3) h.grid.toggleGroup(regionId(random(60)));
        else if (op === 4) h.grid.refresh();
        else if (op === 5) invalidate!();
        else if (op === 6) s.set((rows = rows.filter((r) => r !== row)));
        else if (op === 7) {
          s.set(
            (rows = [...rows.slice(0, at), R(`n${(next += 1)}`, random(60)), ...rows.slice(at)]),
          );
        } else if (op === 8) {
          s.set(
            (rows = rows.map((r) => (r === row ? { ...r, region: `R${pad(random(60))}` } : r))),
          );
        } else if (op === 9) failing = !failing;
        else if (op === 10) {
          const region = row.region;
          const rowCount = rows.filter((r) => r.region === region).length;
          push!({
            kind: "group-update",
            pathKey: encodePathKey([{ field: "region", value: region }]),
            rowCount,
          });
        } else if (random(3) === 0) {
          h.grid.stop();
          h.grid.start();
        } else if (ids(h).includes(row.id)) h.grid.toggleDetail(row.id);
        if (random(2) === 0) h.scheduler.tick();
        else await h.advance(random(90));
      }
      failing = false;
      await answer(h, 10);
      h.grid.refresh();
      await answer(h, 30);
      expect(problems, label).toEqual([]);
      expect(h.grid.getSnapshot().queryState.kind, label).toBe("success");
      h.adapter.resetCalls();
      await answer(h, 10);
      expect(h.adapter.calls, label).toEqual([]);
      // From the top down, the window is what a new grid shows for the same data and expansion.
      // (Groups above a window that was never at the top may still have the counts of before, D-27.)
      const fresh = await mount(memory(rows), {
        initialState: h.grid.getState(),
        detailRows: true,
      });
      for (let index = 0; index <= 320; index += 40) {
        await goTo(h, index);
        await goTo(fresh, index);
        const at = `${label} at ${index}`;
        expect(ids(h), at).toEqual(ids(fresh));
        const rowsOf = (x: FetchHarness<Row>) => ids(x).map((id) => x.grid.getRow(id));
        expect(rowsOf(h), at).toEqual(rowsOf(fresh));
      }
      expect(problems, label).toEqual([]);
      fresh.destroy();
      h.destroy();
    }
  }, 120_000);
});

const many = (count: number, of: (i: number) => Partial<Item> = () => ({})): Partial<Item>[] =>
  Array.from({ length: count }, (_, i) => of(i));

describe("grouped views, second review", () => {
  it("T-GT-29 a grouped view that matches nothing asks once, not for ever", async () => {
    const g = await open(
      many(40, (i) => ({ region: `R${i % 4}` })),
      { groupBy: ["region"] },
    );
    g.log.length = 0;
    g.grid.setFilter({ kind: "predicate", predicate: { field: "n", op: "gte", value: 999 } });
    await g.clock.run(5000);
    expect(g.shown()).toEqual([]);
    expect(g.log.length).toBeLessThanOrEqual(2);
  });

  it("T-GT-30 inline children: a refresh far below the group header asks for something", async () => {
    // One region with 30 accounts of 20 rows; the window sits between two accounts.
    const g = await open(
      many(600, (i) => ({
        region: "R0",
        account: `A${String(Math.floor(i / 20)).padStart(2, "0")}`,
      })),
      { groupBy: ["region", "account"], inline: true, native: false },
    );
    g.grid.expandAllGroups();
    await g.clock.run(1000);
    await g.scroll(300);
    expect(g.problems()).toEqual([]);
    g.server.rows = g.server.rows.map((r) => ({ ...r, v: 1 }));
    g.log.length = 0;
    g.grid.refresh();
    await g.clock.run(3000);
    expect(g.log.length).toBeGreaterThan(0);
    expect(g.problems()).toEqual([]);
  });

  it("T-GT-31 a refresh of a cursor group reads its pages with new cursors", async () => {
    const g = await open(many(100), { groupBy: ["region"], pagination: "cursor", native: false });
    g.grid.toggleGroup(g.shown()[0]!);
    await g.clock.run(1000);
    for (const at of [20, 40, 60, 89]) await g.scroll(at);
    expect(g.problems()).toEqual([]);
    g.server.rows.unshift({ ...g.server.rows[0]!, id: "new", pos: -1 });
    g.grid.refresh();
    await g.clock.run(5000);
    expect(g.problems()).toEqual([]);
  });

  it("T-GT-32 rows that came inline are freed when their group's block is evicted", async () => {
    // 500 groups of 10 rows, at most 14 blocks of 10 kept.
    const g = await open(
      many(5000, (i) => ({ region: `R${String(Math.floor(i / 10)).padStart(3, "0")}` })),
      { groupBy: ["region"], inline: true, maxBlocks: 14 },
    );
    const groups = new Set<string>();
    for (let at = 0; at < 500; at += 12) {
      await g.scroll(at);
      for (const id of g.shown()) groups.add(id);
    }
    expect(groups.size).toBe(500);
    let held = 0;
    for (const id of groups) {
      const row = g.grid.getRenderRow(id);
      const children = row?.kind === "group" ? row.group.children : undefined;
      if (children?.kind === "rows") held += children.rows.length;
    }
    expect(held).toBeLessThanOrEqual(1000);
  });

  it("T-GT-33 expand-all over estimated counts comes to rest", async () => {
    // 30 regions of exactly 10 accounts (one full block) with one row each; the server estimates 11.
    const pad = (n: number): string => String(n).padStart(3, "0");
    const g = await open(
      many(300, (i) => ({ region: `R${pad(Math.floor(i / 10))}`, account: `A${pad(i % 10)}` })),
      { groupBy: ["region", "account"], count: "approximate", maxBlocks: 60 },
      { prefetchRows: 50 },
    );
    g.grid.expandAllGroups();
    await g.clock.run(500);
    await g.scroll(138);
    await g.clock.run(9000);
    g.log.length = 0;
    await g.clock.run(5000); // nobody touches the grid
    expect(g.log.length).toBe(0);
  });

  it("T-GT-34 groups the server dropped are forgotten, and their expansion waits for them", async () => {
    const g = await open(
      many(40, (i) => ({ region: `R${i % 4}` })),
      { groupBy: ["region"] },
    );
    const gone = g.shown()[1]!;
    g.grid.toggleGroup(gone);
    await g.clock.run(1000);
    const all = g.server.rows;
    g.server.rows = all.filter((r) => r.region !== "R1");
    g.grid.refresh();
    await g.clock.run(1000);
    expect(g.grid.getRenderRow(gone)).toBeUndefined();
    expect(g.grid.toggleGroup(gone).ok).toBe(false); // not in the grid any more
    expect(g.grid.getState().expandedGroups).toEqual([gone]);
    expect(g.problems()).toEqual([]);
    g.server.rows = all;
    g.grid.refresh();
    await g.clock.run(1000);
    expect(g.shown()).toContain("r1"); // open again
    expect(g.problems()).toEqual([]);
  });

  it("T-GT-35 a list on its way brings its inline children: they are not asked for as well", async () => {
    const g = await open(
      many(400, (i) => ({ region: `R${Math.floor(i / 100)}` })),
      { groupBy: ["region"], inline: true, native: false },
    );
    g.grid.expandAllGroups();
    await g.clock.run(500);
    g.log.length = 0;
    g.grid.refresh();
    await g.clock.run(20);
    // The header leaves the window, not by much, while its list is being read.
    g.grid.setViewport({ scrollTop: 25 * 32 });
    await g.clock.run(1000);
    expect(g.log.map((r) => r.path)).toEqual([""]);
    expect(g.problems()).toEqual([]);
  });
});

describe("a list of groups that is cut short twice (D-P3-19)", () => {
  /** 20 regions of 5 accounts; R12 is open and starts just below the visible rows. */
  const setup = async () => {
    const rowsOf = (extra: number): Row[] =>
      Array.from({ length: 20 }, (_, g) =>
        Array.from({ length: g === 12 ? 5 + extra : 5 }, (_a, i) => ({
          id: `${g}-${i}`,
          region: `R${pad(g)}`,
          account: `A${pad(Math.min(i, 4))}`,
          n: i,
        })),
      ).flat();
    const s = swappable(rowsOf(0));
    let short = false;
    const inner = s.adapter.getGroupChildren!;
    const adapter: Adapter<Row> = {
      get capabilities() {
        return s.adapter.capabilities;
      },
      columns: s.adapter.columns,
      getRows: s.adapter.getRows,
      getGroupChildren: async (req) => {
        const got = await inner(req);
        if (!short || req.path.length !== 1 || !got.ok || got.value.kind !== "grouped") return got;
        return { ok: true, value: { ...got.value, groups: got.value.groups.slice(0, 1) } };
      },
    };
    const h = await mount(adapter, {
      initialState: stateOf({
        groupBy: [{ field: "region" }, { field: "account" }],
        expandedGroups: [regionId(12)],
      }),
      initialViewport: { containerHeight: ROW_PX * 12, rowHeight: ROW_PX },
    });
    const last = accountId(12, 4);
    const count = (): unknown => {
      const row = h.grid.getRenderRow(last);
      return row?.kind === "group" ? row.group.rowCount : row?.kind;
    };
    return { h, count, change: () => s.set(rowsOf(3)), setShort: (on: boolean) => (short = on) };
  };

  it("T-BC-18 is an error with a retry when it is seen, and is up to date after the retry", async () => {
    const { h, count, change, setShort } = await setup();
    expect(count()).toBe(1);
    change();
    setShort(true);
    h.grid.refresh();
    await answer(h);
    setShort(false);
    expect(count()).toBe(1);
    h.adapter.resetCalls();
    await answer(h);
    expect(h.adapter.calls).toEqual([]); // completed once, then an error: not asked in a loop
    await goTo(h, 8);
    expect(JSON.stringify(h.grid.getSnapshot().queryState)).toContain("maxPageSize");
    h.grid.retry();
    await answer(h);
    expect(count()).toBe(4);
    expect(h.grid.getSnapshot().queryState).not.toHaveProperty("blockError");
    h.destroy();
  });
});
