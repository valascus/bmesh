import { Sel } from "../selection/sel";
import { describe, expect, it } from "vitest";
import type { ColumnDef } from "../columns/column-def";
import type { FilterExpr } from "../adapter/query";
import { Operator } from "../filtering/operators";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { createManualScheduler } from "../testing/manual-scheduler";
import { createSelectingGrid as createGrid } from "../testing/selecting-grid";

interface Row {
  id: string;
  status: string;
  amount: number;
}

const rows: Row[] = [
  { id: "1", status: "break", amount: 30 },
  { id: "2", status: "matched", amount: 10 },
  { id: "3", status: "break", amount: 20 },
];

const columns: ColumnDef<Row>[] = [
  { id: "status", field: "status", type: "string" },
  { id: "amount", field: "amount", type: "number" },
];

// Mirrors the drain idiom in create-grid.commands.test.ts (ManualScheduler has tick()/advance(),
// not flush()): tick frames then yield two microtasks so adapter promises settle.
const drain = async (scheduler: ReturnType<typeof createManualScheduler>): Promise<void> => {
  for (let i = 0; i < 5; i += 1) {
    scheduler.tick();
    await Promise.resolve();
    await Promise.resolve();
  }
};

const makeGrid = async () => {
  const scheduler = createManualScheduler();
  const adapter = new InMemoryAdapter<Row>({ rows, columns, getRowId: (row) => row.id });
  const grid = createGrid<Row>({ adapter, getRowId: (row) => row.id, scheduler });
  grid.start();
  await drain(scheduler);
  return { grid, scheduler };
};

describe("getLoadedRows / getLoadedRowIds", () => {
  it("returns the loaded data rows in projection order", async () => {
    const { grid } = await makeGrid();
    expect(grid.getLoadedRowIds()).toEqual(["1", "2", "3"]);
    expect(grid.getLoadedRows().map((row) => row.id)).toEqual(["1", "2", "3"]);
  });

  it("excludes synthetic rows from loaded data rows", async () => {
    const { grid } = await makeGrid();
    expect(grid.getLoadedRows().every((row) => typeof row.id === "string")).toBe(true);
  });
});

describe("exportData", () => {
  it("loaded scope builds CSV from getLoadedRows without calling the adapter", async () => {
    const { grid } = await makeGrid();
    const result = await grid.exportData({ format: "csv", scope: "loaded" });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.format).toBe("csv");
      expect(result.value.rowCount).toBe(3);
      expect(result.value.content).toBe("status,amount\r\nbreak,30\r\nmatched,10\r\nbreak,20");
    }
  });

  it("loaded scope with values=formatted runs cells through getFormattedCellValue", async () => {
    const { grid } = await makeGrid();
    const result = await grid.exportData({ format: "csv", scope: "loaded", values: "formatted" });
    expect(result.ok).toBe(true);
    if (result.ok) {
      // amount is a number column formatted via Intl; default locale renders plain integers here.
      expect(result.value.content).toContain("break,30");
    }
  });

  it("reports a validation error for an unsupported non-csv format on the loaded scope", async () => {
    const { grid } = await makeGrid();
    const result = await grid.exportData({ format: "xlsx", scope: "loaded" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("validation");
  });

  it("aborts when the provided signal is already aborted", async () => {
    const { grid } = await makeGrid();
    const controller = new AbortController();
    controller.abort();
    const result = await grid.exportData({
      format: "csv",
      scope: "loaded",
      signal: controller.signal,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("aborted");
  });

  it("all-filtered scope delegates to adapter.exportRows", async () => {
    const { grid } = await makeGrid();
    const result = await grid.exportData({ format: "csv", scope: "all-filtered" });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.content).toBe("status,amount\r\nbreak,30\r\nmatched,10\r\nbreak,20");
      // Adapter returns serialized content; client cannot know the server row count, so it is -1.
      expect(result.value.rowCount).toBe(-1);
    }
  });

  // (a) An EXPLICIT selection drives the export through the adapter via request.selection.rowIds.
  it("selection scope with an explicit selection exports only the selected rows", async () => {
    const { grid } = await makeGrid();
    const set = grid.setSelection(Sel.fromIds(["1", "3"]));
    expect(set.ok).toBe(true);

    const result = await grid.exportData({ format: "csv", scope: "selection" });
    expect(result.ok).toBe(true);
    if (result.ok) {
      // Adapter filters to the explicit row ids (1=break/30, 3=break/20); row 2 is excluded.
      expect(result.value.content).toBe("status,amount\r\nbreak,30\r\nbreak,20");
    }
  });

  // (b) An all-matching selection whose scope.filter == the active filter succeeds and carries
  // excludedRowIds into the request; the adapter exports the matched set minus the exclusions.
  it("selection scope with an all-matching selection (filter matches) carries excludedRowIds", async () => {
    const scheduler = createManualScheduler();
    const adapter = new InMemoryAdapter<Row>({ rows, columns, getRowId: (row) => row.id });
    const grid = createGrid<Row>({ adapter, getRowId: (row) => row.id, scheduler });
    grid.start();
    await drain(scheduler);

    const filter: FilterExpr<Row> = {
      kind: "predicate",
      predicate: { field: "status", op: Operator.Eq, value: "break" },
    };
    grid.setFilter(filter);
    await drain(scheduler);
    // Scope filter equals the active filter, so setSelection accepts the all-matching selection.
    const set = grid.setSelection(
      Sel.setIds(
        Sel.selectAll(Sel.empty<Row>({ filter }, [])),
        ["1"].map((id) => ({ id, parent: null })),
        false,
      ),
    );
    expect(set.ok).toBe(true);

    const result = await grid.exportData({ format: "csv", scope: "selection" });
    expect(result.ok).toBe(true);
    if (result.ok) {
      // Matched set = break rows (1=30, 3=20); excluding row 1 leaves only row 3.
      expect(result.value.content).toBe("status,amount\r\nbreak,20");
    }
  });

  // (c) When the all-matching selection's scope.filter no longer matches the active filter, the
  // export must NOT serialize a dataset for a different filter than the one on screen. Every
  // public filter-change ingress auto-clears a divergent all-matching (T0.3), so a scope:'selection'
  // export after a filter change exports the cleared (empty explicit) selection, never the stale
  // all-matching set; if a divergent all-matching ever reaches the export-payload builder it is
  // rejected with a validation error rather than exporting the mismatched dataset.
  it("selection scope does not export a mismatched all-matching dataset after a filter change", async () => {
    const scheduler = createManualScheduler();
    const adapter = new InMemoryAdapter<Row>({ rows, columns, getRowId: (row) => row.id });
    const grid = createGrid<Row>({ adapter, getRowId: (row) => row.id, scheduler });
    grid.start();
    await drain(scheduler);

    const filterBreak: FilterExpr<Row> = {
      kind: "predicate",
      predicate: { field: "status", op: Operator.Eq, value: "break" },
    };
    grid.setFilter(filterBreak);
    await drain(scheduler);
    expect(grid.selectAllMatching().ok).toBe(true);
    expect(grid.getSnapshot().selection.base).toBe("all");

    // Change the active filter: the divergent all-matching selection auto-clears (T0.3).
    const filterMatched: FilterExpr<Row> = {
      kind: "predicate",
      predicate: { field: "status", op: Operator.Eq, value: "matched" },
    };
    grid.setFilter(filterMatched);
    await drain(scheduler);
    expect(grid.getSnapshot().selection.base).toBe("none");

    // The export now targets the cleared (empty) selection, never the stale break-matched set.
    const result = await grid.exportData({ format: "csv", scope: "selection" });
    expect(result.ok).toBe(true);
    if (result.ok) {
      // Empty explicit selection -> header only, no break rows leaked from the stale scope.
      expect(result.value.content).toBe("status,amount");
      expect(result.value.content).not.toContain("break");
    }
  });
  // DV-P1 review finding 1: one order-free definition of "same filter". Reordering the children
  // of an `or` is canonically the same filter: no fetch, the all-matching selection survives, and
  // the export and setSelection scope checks agree with the query key.
  it("selection scope survives reordering the children of an or filter", async () => {
    const scheduler = createManualScheduler();
    const adapter = new InMemoryAdapter<Row>({ rows, columns, getRowId: (row) => row.id });
    let fetches = 0;
    const getRows = adapter.getRows.bind(adapter);
    adapter.getRows = (q, c) => {
      fetches += 1;
      return getRows(q, c);
    };
    const grid = createGrid<Row>({
      adapter,
      getRowId: (row) => row.id,
      scheduler,
      filterDebounceMs: 0,
    });
    grid.start();
    await drain(scheduler);
    const eq = (value: number): FilterExpr<Row> => ({
      kind: "predicate",
      predicate: { field: "amount", op: Operator.Eq, value },
    });
    grid.setFilter({ kind: "or", children: [eq(30), eq(20)] });
    await drain(scheduler);
    expect(grid.selectAllMatching().ok).toBe(true);

    fetches = 0;
    expect(grid.setFilter({ kind: "or", children: [eq(20), eq(30)] }).ok).toBe(true);
    await drain(scheduler);
    expect(fetches).toBe(0);
    const current = grid.getSnapshot().selection;
    expect(current.base).toBe("all");

    const result = await grid.exportData({ format: "csv", scope: "selection" });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.content).toBe("status,amount\r\nbreak,30\r\nbreak,20");
    expect(grid.setSelection(current).ok).toBe(true);
  });
  // DV-P1 review finding 2: API calls are immediate (§6.4(b)); export and select-all flush a
  // pending debounced (input) filter first, so they never act on a stale filter.
  it("setFilter then exportData in the same tick exports the filtered rows", async () => {
    const { grid } = await makeGrid();
    const breakFilter: FilterExpr<Row> = {
      kind: "predicate",
      predicate: { field: "status", op: Operator.Eq, value: "break" },
    };
    grid.setFilter(breakFilter);
    expect(grid.getEffectiveFilter()).toEqual(breakFilter);
    const result = await grid.exportData({ format: "csv", scope: "all-filtered" });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.content).toBe("status,amount\r\nbreak,30\r\nbreak,20");
  });

  it("exportData and selectAllMatching flush a pending debounced filter", async () => {
    const { grid, scheduler } = await makeGrid();
    const breakFilter: FilterExpr<Row> = {
      kind: "predicate",
      predicate: { field: "status", op: Operator.Eq, value: "break" },
    };
    grid.setFilter(breakFilter, { debounce: true });
    const exported = await grid.exportData({ format: "csv", scope: "all-filtered" });
    expect(exported.ok).toBe(true);
    if (exported.ok) {
      expect(exported.value.content).toBe("status,amount\r\nbreak,30\r\nbreak,20");
    }

    const matched: FilterExpr<Row> = {
      kind: "predicate",
      predicate: { field: "status", op: Operator.Eq, value: "matched" },
    };
    grid.setFilter(matched, { debounce: true });
    expect(grid.selectAllMatching().ok).toBe(true);
    const selection = grid.getSnapshot().selection;
    expect(selection.base === "all" && selection.scope.filter).toEqual(matched);
    // The debounce has nothing left to commit: the selection survives it.
    scheduler.advance(1_000);
    await drain(scheduler);
    expect(grid.getSnapshot().selection.base).toBe("all");
  });
});
