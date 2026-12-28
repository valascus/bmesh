/**
 * P3 review: requests in flight (findings 3 to 6 and 11 to 13, and D-P3-4). A window must never stay
 * blank or loading because of an aborted, failed, rejected or superseded request.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { gridError } from "../adapter/errors";
import type { Range } from "../adapter/query";
import { createFetchHarness, describeReason, type FetchHarness } from "./fetch-determinism.harness";
import {
  createTestServer,
  goTo,
  jumpTo,
  LATENCY,
  makeRows,
  mountServer,
  ROW_PX,
  type ServerRow,
  shownIds,
  visibleIds,
} from "./fetch-server.harness";

const offsetOf = (r: Range): number => (r.kind === "offset" ? r.offset : -1);
const page50 = { maxPageSize: 50 };

describe("P3 review: failed and aborted requests", () => {
  it("INV-15 a failed block never hides the loaded rows after it", async () => {
    const server = createTestServer(makeRows(10_000), {
      capabilities: page50,
      failWith: (r) => (offsetOf(r) === 2_000 ? gridError("network", "down") : undefined),
    });
    const h = await mountServer(server);
    // Rows 2,055..2,074 are all loaded; only the overscan above starts in the failed block.
    await goTo(h, 2_055);
    expect(visibleIds(h)).toEqual(
      makeRows(2_075)
        .slice(2_055)
        .map((r) => r.id),
    );
    // Partly on the failed block: the loaded rows sit at their own offsets below the hole.
    await goTo(h, 2_040);
    expect(visibleIds(h).slice(0, 10)).toEqual(Array.from({ length: 10 }, () => undefined));
    expect(visibleIds(h).slice(10)).toEqual(
      makeRows(2_060)
        .slice(2_050)
        .map((r) => r.id),
    );
    const snap = h.grid.getSnapshot();
    expect(snap.queryState).toMatchObject({ kind: "success", blockError: { kind: "network" } });
    const hole = snap.rows[2_045 - snap.rowsStartIndex];
    expect(hole).toEqual({ kind: "placeholder", rowId: "root#2045", level: 0, state: "error" });
    // A placeholder is not a row: nothing loaded, nothing to look up.
    expect(h.grid.getRow(hole!.rowId)).toBeUndefined();
    expect(h.grid.getLoadedRowIds()).not.toContain(hole!.rowId);
    h.destroy();
  });

  it("INV-15 a failed block between two loaded ones leaves both on screen", async () => {
    const server = createTestServer(makeRows(10_000), {
      capabilities: page50,
      failWith: (r) => (offsetOf(r) === 2_000 ? gridError("network", "down") : undefined),
    });
    const h = await mountServer(server, {
      initialViewport: { containerHeight: ROW_PX * 80, rowHeight: ROW_PX },
    });
    await goTo(h, 1_985);
    const shown = shownIds(h);
    expect(shown.get(1_999)).toBe("r1999");
    expect(shown.get(2_000)).toBeUndefined();
    expect(shown.get(2_050)).toBe("r2050");
    expect(shown.get(2_064)).toBe("r2064");
    h.destroy();
  });

  it.each(["aborted", "network"] as const)(
    "a late %s reply to an aborted request leaves the newer request alone",
    async (late) => {
      const server = createTestServer(makeRows(100_000), { abortDelay: 60 });
      const h = await mountServer(server);
      if (late === "network") {
        // A server that ignores the abort and then fails.
        const inner = h.adapter.inner;
        const getRows = inner.getRows.bind(inner);
        let first = true;
        (inner as { getRows: typeof inner.getRows }).getRows = (query, ctx) => {
          if (!first) return getRows(query, ctx);
          first = false;
          return new Promise((resolve) => {
            h.scheduler.scheduleAfter(LATENCY, () =>
              resolve({ ok: false, error: gridError("network", "late") }),
            );
          });
        };
      }
      const warnings: string[] = [];
      h.grid.diagnostics.subscribeWarnings((w) => warnings.push(w.kind));
      await jumpTo(h, 10_000);
      h.scheduler.advance(20);
      h.grid.setViewport({ scrollTop: 0 });
      await h.settle();
      h.scheduler.advance(20);
      h.grid.setViewport({ scrollTop: 10_000 * ROW_PX });
      await h.settle();
      // The fling settles, the late reply lands, then the newer request answers.
      await h.advance(80);
      await h.advance(LATENCY);
      await h.advance(LATENCY);
      expect(visibleIds(h)[0]).toBe("r10000");
      expect(visibleIds(h)).not.toContain(undefined);
      expect(h.grid.getSnapshot().queryState.kind).toBe("success");
      expect(warnings).not.toContain("duplicate-fetch");
      h.destroy();
    },
  );

  it("setAdapter to a failing adapter while scrolled shows the error", async () => {
    const h = await mountServer(createTestServer(makeRows(10_000)));
    await goTo(h, 5_000);
    const failing = createTestServer([], { failWith: () => gridError("network", "down") });
    expect(h.grid.setAdapter(failing.adapter(() => h)).ok).toBe(true);
    await h.settle();
    await h.advance(LATENCY);
    expect(h.grid.getSnapshot().queryState.kind).toBe("error");
    h.destroy();
  });

  it("a first load that fails after a scroll, stop and start shows the error", async () => {
    const server = createTestServer(makeRows(10_000), {
      failWith: () => gridError("network", "down"),
    });
    const h: FetchHarness<ServerRow> = createFetchHarness<ServerRow>({
      adapter: server.adapter(() => h),
      getRowId: (r) => r.id,
      initialViewport: { containerHeight: ROW_PX * 20, rowHeight: ROW_PX },
    });
    await h.settle();
    await jumpTo(h, 5_000);
    h.grid.stop();
    h.grid.start();
    await h.settle();
    await h.advance(LATENCY);
    expect(h.grid.getSnapshot().queryState.kind).toBe("error");
    h.destroy();
  });

  it("a refetch that fails after stop and start says so next to the kept rows", async () => {
    const server = createTestServer(makeRows(10_000));
    const h = await mountServer(server);
    await goTo(h, 5_000);
    server.failWith = () => gridError("network", "down");
    h.grid.refresh({ mode: "reset" });
    h.grid.stop();
    h.grid.start();
    await h.settle();
    await h.advance(LATENCY);
    await h.advance(LATENCY);
    expect(h.grid.getSnapshot().queryState).toMatchObject({ blockError: { kind: "network" } });
    h.destroy();
  });

  describe("a rejected getRows promise", () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => void unhandled.push(reason);
    beforeEach(() => {
      unhandled.length = 0;
      process.on("unhandledRejection", onUnhandled);
    });
    afterEach(() => void process.off("unhandledRejection", onUnhandled));

    it("is an error that is not called a network fault, and retry recovers", async () => {
      const server = createTestServer(makeRows(100), { rejectWith: new TypeError("fetch failed") });
      const h = await mountServer(server);
      await h.advance(0);
      const qs = h.grid.getSnapshot().queryState;
      expect(qs).toMatchObject({
        kind: "error",
        error: { kind: "unknown", message: "fetch failed", cause: server.rejectWith },
      });
      server.rejectWith = undefined;
      h.grid.retry();
      await h.settle();
      await h.advance(LATENCY);
      expect(visibleIds(h)[0]).toBe("r0");
      expect(unhandled).toEqual([]);
      h.destroy();
    });
  });
});

describe("P3 review: retry, fling and repeated refreshes", () => {
  it("cached rows show at once while a read-ahead or a revalidation is in flight", async () => {
    const h = await mountServer(createTestServer(makeRows(10_000)));
    for (let row = 20; row <= 440; row += 20) {
      h.scheduler.advance(40);
      h.grid.setViewport({ scrollTop: row * ROW_PX });
      await h.settle();
    }
    // The read-ahead past row 500 is in flight; the rows on screen are cached.
    expect(visibleIds(h)[0]).toBe("r440");
    await h.advance(LATENCY);
    await goTo(h, 5_000);
    h.grid.refresh();
    await h.settle();
    await h.advance(LATENCY);
    // Back to stale rows: shown now, revalidated behind.
    await jumpTo(h, 100);
    expect(visibleIds(h)[0]).toBe("r100");
    h.destroy();
  });

  it("D-P3-4 one retry covers the whole failed request", async () => {
    let failing = true;
    const server = createTestServer(makeRows(100_000), {
      failWith: (r) => (failing && offsetOf(r) >= 500 ? gridError("network", "down") : undefined),
    });
    const h = await mountServer(server);
    // A slow scroll: the read-ahead past row 500 is one 500-row request, and it fails.
    for (let row = 20; row <= 480; row += 20) {
      h.scheduler.advance(40);
      h.grid.setViewport({ scrollTop: row * ROW_PX });
      await h.settle();
    }
    await h.advance(LATENCY);
    await goTo(h, 495);
    expect(h.grid.getSnapshot().queryState).toMatchObject({ blockError: { kind: "network" } });
    failing = false;
    h.adapter.resetCalls();
    h.grid.retry();
    await h.settle();
    await h.advance(LATENCY);
    expect(h.adapter.calls).toHaveLength(1);
    expect(h.adapter.calls[0]!.query.range).toEqual({ kind: "offset", offset: 500, limit: 500 });
    // The rest of that read-ahead is there: no further error and no further "Try again".
    h.adapter.resetCalls();
    for (const row of [600, 700, 800, 900]) {
      await goTo(h, row);
      expect(visibleIds(h)[0]).toBe(`r${row}`);
      expect(h.grid.getSnapshot().queryState).not.toHaveProperty("blockError");
    }
    expect(h.adapter.calls.filter((c) => c.reason?.kind === "retry")).toEqual([]);
    h.destroy();
  });

  it("a sort right after a scroll is fetched at once, with its own reason", async () => {
    const h = await mountServer(createTestServer(makeRows(100_000)));
    await goTo(h, 1_000);
    h.scheduler.advance(200);
    h.grid.setViewport({ scrollTop: 1_010 * ROW_PX });
    await h.settle();
    h.adapter.resetCalls();
    h.scheduler.advance(16);
    h.grid.setViewport({ scrollTop: 1_200 * ROW_PX });
    h.grid.setSort([{ field: "n", direction: "desc" }]);
    await h.settle();
    expect(h.adapter.calls.map((c) => describeReason(c.reason))).toEqual(["query-changed:sort"]);
    h.destroy();
  });

  it("refresh reset right after a scroll is fetched at once, with its own reason", async () => {
    const h = await mountServer(createTestServer(makeRows(100_000)));
    await goTo(h, 1_000);
    h.scheduler.advance(200);
    h.grid.setViewport({ scrollTop: 1_010 * ROW_PX });
    await h.settle();
    h.adapter.resetCalls();
    h.scheduler.advance(16);
    h.grid.refresh({ mode: "reset" });
    await h.settle();
    expect(h.adapter.calls.map((c) => describeReason(c.reason))).toEqual(["refresh:reset"]);
    h.destroy();
  });

  it("refresh() faster than the server still updates, and ends on the latest data", async () => {
    const server = createTestServer(makeRows(1_000), { readAt: "request" });
    const h = await mountServer(server);
    h.adapter.resetCalls();
    for (let i = 1; i <= 10; i += 1) {
      server.rows = makeRows(1_000).map((r) => (r.n === 0 ? { ...r, n: -i } : r));
      h.grid.refresh();
      await h.settle();
      h.scheduler.advance(40);
      await h.settle();
      // Progress while the calls keep coming: the first answer was not thrown away.
      if (i === 5) expect(h.grid.getRow("r0")!.n).toBeLessThan(0);
    }
    expect(h.adapter.calls.filter((c) => c.signal?.aborted)).toEqual([]);
    await h.advance(LATENCY);
    await h.advance(LATENCY);
    expect(h.grid.getRow("r0")!.n).toBe(-10);
    expect(h.adapter.calls.length).toBeLessThanOrEqual(6);
    // At rest: nothing more.
    h.adapter.resetCalls();
    await h.advance(LATENCY * 5);
    expect(h.adapter.calls).toEqual([]);
    h.destroy();
  });

  it("a revalidate never shows a row twice while its blocks land one by one", async () => {
    const server = createTestServer(makeRows(1_000), { capabilities: page50 });
    const h = await mountServer(server);
    await goTo(h, 90);
    const repeated: string[] = [];
    h.grid.subscribe(() => {
      const ids = h.grid.getSnapshot().rowIdByIndex;
      if (new Set(ids).size !== ids.length) repeated.push(ids.join(","));
      if (visibleIds(h).includes(undefined)) repeated.push("blank");
    });
    // The later block answers first.
    server.latency = (r) => (offsetOf(r) >= 100 ? 50 : 150);
    server.rows = [{ id: "new", n: -1 }, ...makeRows(1_000)];
    h.grid.refresh();
    await h.settle();
    await h.advance(50);
    await h.advance(100);
    // A row came in above: the rows on screen keep their place (INV-24).
    expect(visibleIds(h)[0]).toBe("r90");
    expect(visibleIds(h).at(-1)).toBe("r109");
    expect(repeated).toEqual([]);
    h.destroy();
  });
});
