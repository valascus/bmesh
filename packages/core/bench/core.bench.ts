/**
 * Core microbenchmarks (vitest bench, node). Run: `bun run bench`.
 *
 * Every grid here runs on a manual scheduler, so a "frame" is `scheduler.tick()` and the numbers
 * are pure core cost: no DOM, no React. Data comes from the shared synthetic fixture
 * (`perf/fixtures`), the same rows the browser harness feeds to the grid.
 */
import { describe } from "vitest";
import { bench } from "../../../scripts/bench";
import { createGrid, InMemoryAdapter, type GridApi, type Patch } from "@bmesh/core";
import {
  createManualScheduler,
  createSyntheticAdapter,
  makeRow,
  perfColumns,
  perfGetRowId,
  type ManualScheduler,
  type PerfRow,
} from "@bmesh/core/testing";

const ROW_HEIGHT = 32;
const VIEWPORT = { containerHeight: 900, containerWidth: 1440, rowHeight: ROW_HEIGHT };

const settle = async (scheduler: ManualScheduler, rounds = 4): Promise<void> => {
  for (let i = 0; i < rounds; i += 1) {
    scheduler.tick();
    await new Promise((resolve) => setImmediate(resolve));
  }
};

interface Fixture {
  api: GridApi<PerfRow>;
  scheduler: ManualScheduler;
  adapter: ReturnType<typeof createSyntheticAdapter>;
}

const mountGrid = async (
  rowCount: number,
  grouped?: { groups: number; rowsPerGroup: number },
): Promise<Fixture> => {
  const scheduler = createManualScheduler();
  const adapter = createSyntheticAdapter({ rowCount, ...(grouped ? { grouped } : {}) });
  const api = createGrid<PerfRow>({
    adapter,
    getRowId: perfGetRowId,
    scheduler,
    initialViewport: VIEWPORT,
    filterDebounceMs: 0,
    ...(grouped
      ? {
          initialState: {
            version: 3,
            columns: { order: [], widths: {}, hidden: [], pinned: {} },
            sort: [],
            groupBy: [{ field: "account" }],
            expandedGroups: [],
            expandedDetail: [],
            selection: { kind: "explicit", rowIds: [] },
          },
        }
      : {}),
  });
  await settle(scheduler);
  return { api, scheduler, adapter };
};

/** Scroll through `positions` so the row cache holds that many ranges. */
const warmCache = async (fixture: Fixture, positions: readonly number[]): Promise<void> => {
  for (const top of positions) {
    fixture.api.setViewport({ scrollTop: top });
    await settle(fixture.scheduler);
  }
};

// --- Fixtures (top-level await: built once per file) -------------------------------------------

const flat = await mountGrid(100_000);
// 8 cached 500-row ranges around rows 0..4000 (the default maxCachedRanges).
await warmCache(
  flat,
  Array.from({ length: 8 }, (_, i) => i * 500 * ROW_HEIGHT),
);
await warmCache(flat, [1000 * ROW_HEIGHT]);

const grouped = await mountGrid(0, { groups: 10_000, rowsPerGroup: 500 });
const groupIds = grouped.api
  .getSnapshot()
  .rows.filter((row) => row.kind === "group")
  .slice(0, 5)
  .map((row) => row.rowId);
for (const id of groupIds) {
  grouped.api.toggleGroup(id);
  await settle(grouped.scheduler);
}
const toggledGroupId = groupIds[4]!;

const assertNonEmpty = (label: string, count: number): void => {
  if (count === 0) throw new Error(`bench fixture "${label}" is empty`);
};

const patchGrid = await mountGrid(100_000);
// Dedicated grid: the projection benches scroll `flat`, which can evict the rows looked up here.
const lookupGrid = await mountGrid(100_000);

const inMemoryRows = Array.from({ length: 100_000 }, (_, i) => makeRow(i));
const inMemory = new InMemoryAdapter<PerfRow>({
  rows: inMemoryRows,
  columns: perfColumns,
  getRowId: perfGetRowId,
});

// --- Benches ------------------------------------------------------------------------------------

describe("projection", () => {
  let step = 0;
  bench("flat 100k: scroll one row + frame (cached)", () => {
    step = (step + 1) % 200;
    flat.api.setViewport({ scrollTop: (1000 + step) * ROW_HEIGHT });
    flat.scheduler.tick();
  });

  let gstep = 0;
  bench("grouped 10k×500 (5 expanded): scroll one row + frame", () => {
    gstep = (gstep + 1) % 200;
    grouped.api.setViewport({ scrollTop: (100 + gstep) * ROW_HEIGHT });
    grouped.scheduler.tick();
  });

  bench("grouped: collapse + expand a loaded group (+ frame)", () => {
    grouped.api.toggleGroup(toggledGroupId);
    grouped.scheduler.tick();
    grouped.api.toggleGroup(toggledGroupId);
    grouped.scheduler.tick();
  });
});

/** Consumed results, so V8 cannot dead-code-eliminate the measured calls. */
let sink = 0;
export const readSink = (): number => sink;

describe("cell lookup + format", () => {
  const snapshotRows = lookupGrid.api
    .getLoadedRowIds()
    .slice(0, 40)
    .map((rowId) => ({ rowId }));
  assertNonEmpty("flat loaded rows", snapshotRows.length);
  const columnIds = perfColumns.map((column) => column.id);
  bench("getFormattedCellValue: 40 rows × 32 columns", () => {
    for (const row of snapshotRows) {
      for (const columnId of columnIds) {
        sink += lookupGrid.api.getFormattedCellValue(row.rowId, columnId).length;
      }
    }
  });
  bench("getCellValue: 40 rows × 32 columns", () => {
    for (const row of snapshotRows) {
      for (const columnId of columnIds) {
        if (lookupGrid.api.getCellValue(row.rowId, columnId) !== undefined) sink += 1;
      }
    }
  });
});

describe("live patches", () => {
  const ids = patchGrid.api.getSnapshot().rows.map((row) => row.rowId);
  assertNonEmpty("patch grid rows", ids.length);
  let value = 0;
  bench("5,000 cell patches (visible rows) + flush", () => {
    const patches: Patch<PerfRow>[] = [];
    for (let i = 0; i < 5_000; i += 1) {
      value += 1;
      patches.push({
        kind: "cell-update",
        rowId: ids[i % ids.length]!,
        field: "amount",
        value,
        previousValue: value - 1,
      });
    }
    patchGrid.adapter.emit(patches);
    patchGrid.scheduler.tick();
  });
});

describe("in-memory adapter (100k rows)", () => {
  let offset = 0;
  bench("getRows 100-row page, sorted by amount", async () => {
    offset = (offset + 100) % 90_000;
    await inMemory.getRows({
      range: { kind: "offset", offset, limit: 100 },
      sort: [{ field: "amount", direction: "desc" }],
    });
  });
  bench("getRows 100-row page, unsorted", async () => {
    offset = (offset + 100) % 90_000;
    await inMemory.getRows({ range: { kind: "offset", offset, limit: 100 } });
  });
});

describe("mount (core only, to first projection)", () => {
  for (const rowCount of [1_000, 100_000, 1_000_000]) {
    bench(`createGrid + first page, ${rowCount.toLocaleString("en-US")} rows`, async () => {
      const fixture = await mountGrid(rowCount);
      fixture.api.destroy();
    });
  }
  bench("createGrid + first page, grouped 10k×500", async () => {
    const fixture = await mountGrid(0, { groups: 10_000, rowsPerGroup: 500 });
    fixture.api.destroy();
  });
});
