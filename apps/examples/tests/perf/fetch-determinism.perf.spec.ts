import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";

// T-PF-10 (master plan 10.2): the browser fetch-determinism session on the 10.1 reference fixture
// (`perf-finance-split`: two grids, 200k server rows each, seeded 120 ms latency adapter).
//
// - PF-FETCH-0: a scripted churn session (parent re-render x100, callback/columns identity churn
//   x100, density x10, column resize/reorder/pin/hide x20, selection x100, locale x2) issues 0
//   row/group adapter requests. Aux requests are counted separately (INV-1).
// - PF-FETCH-DUP: 0 `duplicate-fetch` dev warnings over the whole session, from page load on.
//   `refetchAfterEviction` is reported, never gated.
// - PF-FETCH-QUERY: one filter change + one sort change in the same frame produce exactly 1
//   `query-changed` request per grid.
//
// `playwright.perf.config.ts` reads `perf/browser`, not this folder, so the default
// `playwright.config.ts` runs it; select it with `--grep @perf`.

interface Counters {
  byReason: Record<string, number>;
  rowAndGroupRequests: number;
  auxRequests: number;
  refetchAfterEviction: number;
  staleDropped: number;
  aborted: number;
}

interface Warning {
  kind: string;
}

interface DiagEvent {
  reason?: { kind: string };
  phase?: string;
  scope?: string;
}

interface SessionActions {
  rerender(count: number): void;
  churn(count: number): void;
  density(count: number, rowHeights: readonly number[]): void;
  columnOps(count: number): void;
  selection(count: number): void;
  locale(locales: readonly string[]): void;
  filterAndSort(): void;
}

interface DiagGrid {
  events: DiagEvent[];
  warnings: Warning[];
  getCounters(): Counters;
  inFlight(): number;
}

type Side = "left" | "right";
const SIDES: readonly Side[] = ["left", "right"];

const SETTLE_QUIET_MS = 400;

// `perf/results/` (git-ignored) is where `perf/compare-perf.ts` reads the harness outputs.
const writeResult = (name: string, values: Record<string, number>): void => {
  const dir = fileURLToPath(new URL("../../../../perf/results/", import.meta.url));
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${dir}${name}`, `${JSON.stringify(values, null, 2)}\n`);
};

const snapshot = (page: Page) =>
  page.evaluate(() => {
    const diag = (window as unknown as { __bmeshDiagnostics: Record<string, DiagGrid> })
      .__bmeshDiagnostics;
    const split = (
      window as unknown as { __bmeshPerfSplit: Record<string, { adapter: { calls: number } }> }
    ).__bmeshPerfSplit;
    const out: Record<
      string,
      {
        counters: Counters;
        warnings: Warning[];
        inFlight: number;
        eventCount: number;
        adapterCalls: number;
      }
    > = {};
    for (const side of ["left", "right"]) {
      const grid = diag[side]!;
      out[side] = {
        counters: grid.getCounters(),
        warnings: [...grid.warnings],
        inFlight: grid.inFlight(),
        eventCount: grid.events.length,
        adapterCalls: split[side]!.adapter.calls,
      };
    }
    return out;
  });

/** Waits until both grids have nothing in flight and issued no new request for a quiet period. */
const settle = async (page: Page): Promise<void> => {
  let last = -1;
  let quietSince = Date.now();
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const state = await snapshot(page);
    const total = SIDES.reduce(
      (sum, side) => sum + state[side]!.eventCount + state[side]!.inFlight * 1_000_000,
      0,
    );
    const busy = SIDES.some((side) => state[side]!.inFlight > 0);
    if (busy || total !== last) {
      last = total;
      quietSince = Date.now();
    } else if (Date.now() - quietSince >= SETTLE_QUIET_MS) return;
    await page.waitForTimeout(50);
  }
  throw new Error("grids did not settle within 20 s");
};

const open = async (page: Page): Promise<void> => {
  await page.goto("/?example=perf-finance-split");
  await page.waitForFunction(
    () =>
      (window as unknown as { __bmeshPerfSplit?: unknown }).__bmeshPerfSplit !== undefined &&
      Object.keys((window as unknown as { __bmeshDiagnostics?: object }).__bmeshDiagnostics ?? {})
        .length === 2,
  );
  for (const label of ["Left grid", "Right grid"]) {
    await expect(
      page.locator(`[data-perf-grid="${label}"] [role="row"][data-bmesh-row-id]`).first(),
    ).toBeVisible({ timeout: 15_000 });
  }
  await settle(page);
};

const act = <K extends keyof SessionActions>(
  page: Page,
  name: K,
  ...args: Parameters<SessionActions[K]>
): Promise<void> =>
  page.evaluate(
    ([action, params]) => {
      const actions = (window as unknown as { __bmeshPerfSplit: { actions: SessionActions } })
        .__bmeshPerfSplit.actions;
      (actions[action as keyof SessionActions] as (...a: unknown[]) => void)(
        ...(params as unknown[]),
      );
    },
    [name, args] as const,
  );

const frames = (page: Page, count: number): Promise<void> =>
  page.evaluate(
    (n) =>
      new Promise<void>((resolve) => {
        let left = n;
        const tick = () => (--left <= 0 ? resolve() : requestAnimationFrame(tick));
        requestAnimationFrame(tick);
      }),
    count,
  );

test.describe("@perf fetch determinism", () => {
  test.skip(({ browserName }) => browserName !== "chromium", "perf contract runs on Chromium");

  test("@perf T-PF-10 PF-FETCH-0 / PF-FETCH-DUP: churn session issues 0 row/group requests, 0 duplicates", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await open(page);
    const start = await snapshot(page);
    // The initial load is not part of the churn budget but is part of the duplicate budget.
    for (const side of SIDES) expect(start[side]!.counters.rowAndGroupRequests).toBeGreaterThan(0);

    const phases: [string, () => Promise<void>][] = [
      ["parent re-render x100", () => act(page, "rerender", 100)],
      ["callback/columns identity churn x100", () => act(page, "churn", 100)],
      ["density x10", () => act(page, "density", 10, [32, 36, 24, 40])],
      ["column resize/reorder/pin/hide x20", () => act(page, "columnOps", 20)],
      ["selection x100", () => act(page, "selection", 100)],
      ["locale x2", () => act(page, "locale", ["de-DE", "en"])],
    ];
    const perPhase: string[] = [];
    let previous = start;
    for (const [name, run] of phases) {
      await run();
      await frames(page, 4);
      await page.waitForTimeout(150);
      const now = await snapshot(page);
      const delta = SIDES.map(
        (side) =>
          `${side}: rowGroup +${now[side]!.counters.rowAndGroupRequests - previous[side]!.counters.rowAndGroupRequests}, aux +${now[side]!.counters.auxRequests - previous[side]!.counters.auxRequests}`,
      ).join("; ");
      perPhase.push(`${name} -> ${delta}`);
      previous = now;
    }
    await settle(page);
    const end = await snapshot(page);

    // Controls: the session really changed things (the last density, 36 px, is on screen), and the
    // counters are live (a far scroll is a `window` request), so the zeros above are measurements.
    const rowHeight = await page
      .locator('[data-perf-grid="Left grid"] [role="row"][data-bmesh-row-id]')
      .first()
      .evaluate((el) => el.getBoundingClientRect().height);
    expect(Math.round(rowHeight), "the density session left the row at its last density").toBe(36);

    const rowGroup = SIDES.map(
      (side) => end[side]!.counters.rowAndGroupRequests - start[side]!.counters.rowAndGroupRequests,
    );
    const aux = SIDES.map(
      (side) => end[side]!.counters.auxRequests - start[side]!.counters.auxRequests,
    );
    const adapterCalls = SIDES.map((side) => end[side]!.adapterCalls - start[side]!.adapterCalls);
    const duplicates = SIDES.map(
      (side) => end[side]!.warnings.filter((w) => w.kind === "duplicate-fetch").length,
    );
    const refetchAfterEviction = SIDES.map((side) => end[side]!.counters.refetchAfterEviction);
    const otherWarnings = SIDES.flatMap((side) =>
      end[side]!.warnings.filter((w) => w.kind !== "duplicate-fetch").map((w) => w.kind),
    );

    const report =
      `PF-FETCH-0 rowGroupRequests left/right=${rowGroup.join("/")} auxRequests=${aux.join("/")} ` +
      `adapterCalls=${adapterCalls.join("/")} | PF-FETCH-DUP duplicateFetches=${duplicates.join("/")} ` +
      `refetchAfterEviction=${refetchAfterEviction.join("/")} | initialRowGroupRequests=${SIDES.map((s) => start[s]!.counters.rowAndGroupRequests).join("/")} ` +
      `otherWarnings=[${otherWarnings.join(",")}]`;
    console.log(report);
    console.log(perPhase.join("\n"));
    test.info().annotations.push({ type: "PF-FETCH", description: report });
    writeResult("fetch-session.json", {
      rowGroupRequests: Math.max(...rowGroup),
      auxRequests: Math.max(...aux),
      duplicateFetches: Math.max(...duplicates),
      refetchAfterEviction: Math.max(...refetchAfterEviction),
    });

    expect(rowGroup, `PF-FETCH-0 row/group requests (left/right)\n${perPhase.join("\n")}`).toEqual([
      0, 0,
    ]);
    expect(adapterCalls, "adapter getRows calls during the session").toEqual([0, 0]);
    expect(duplicates, "PF-FETCH-DUP duplicate-fetch warnings (whole session)").toEqual([0, 0]);

    await page.evaluate(() =>
      (
        window as unknown as {
          __bmeshPerfSplit: { left: { api: { setViewport(v: { scrollTop: number }): unknown } } };
        }
      ).__bmeshPerfSplit.left.api.setViewport({ scrollTop: 400_000 }),
    );
    await page.waitForTimeout(300);
    const control = await snapshot(page);
    expect(
      control.left!.counters.rowAndGroupRequests,
      "control: a far scroll must register as a row request",
    ).toBeGreaterThan(end.left!.counters.rowAndGroupRequests);
  });

  test("@perf T-PF-10 PF-FETCH-QUERY: a filter + sort change in the same frame is 1 query-changed request per grid", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await open(page);
    const start = await snapshot(page);
    await act(page, "filterAndSort");
    await page.waitForTimeout(100);
    await settle(page);
    const end = await snapshot(page);

    const queryChanged = SIDES.map(
      (side) =>
        (end[side]!.counters.byReason["query-changed"] ?? 0) -
        (start[side]!.counters.byReason["query-changed"] ?? 0),
    );
    const otherRowGroup = SIDES.map(
      (side) =>
        end[side]!.counters.rowAndGroupRequests -
        start[side]!.counters.rowAndGroupRequests -
        queryChanged[SIDES.indexOf(side)]!,
    );
    const duplicates = SIDES.map(
      (side) => end[side]!.warnings.filter((w) => w.kind === "duplicate-fetch").length,
    );
    const report = `PF-FETCH-QUERY query-changed requests left/right=${queryChanged.join("/")} otherRowGroup=${otherRowGroup.join("/")} duplicateFetches=${duplicates.join("/")}`;
    console.log(report);
    test.info().annotations.push({ type: "PF-FETCH-QUERY", description: report });
    writeResult("fetch-query.json", {
      queryChangedRequests: Math.max(...queryChanged),
      queryChangedRequestsMin: Math.min(...queryChanged),
    });

    expect(queryChanged, "query-changed requests per grid (left/right)").toEqual([1, 1]);
    expect(duplicates).toEqual([0, 0]);
  });
});
