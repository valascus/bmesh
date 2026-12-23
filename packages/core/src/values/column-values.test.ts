import { describe, expect, it, vi } from "vitest";
import type { Adapter } from "../adapter/adapter";
import type { ColumnDef } from "../columns/column-def";
import { createDiagnostics } from "../diagnostics/diagnostics";
import { createFetchHarness, expectRequests } from "../fetch/fetch-determinism.harness";
import type { ColumnOverlay } from "../grid/column-overlay";
import { createGridEventChannels } from "../grid/internal/events";
import type { GridContext } from "../grid/internal/seams";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { createManualScheduler } from "../testing/manual-scheduler";
import { createColumnValues, type ColumnValuesStore } from "./column-values";

interface Row {
  id: string;
  amount: number;
  region: string;
}

const schema: ColumnDef<Row>[] = [
  { id: "amount", field: "amount", type: "number" },
  { id: "region", field: "region", type: "string" },
];

const rows: Row[] = Array.from({ length: 2_000 }, (_, i) => ({
  id: String(i),
  amount: 1234.5 + i,
  region: i % 2 === 0 ? "EU" : "US",
}));

const adapter = () => new InMemoryAdapter<Row>({ rows, columns: schema, getRowId: (r) => r.id });

describe("T-FD-01 columns identity changes cause 0 fetches", () => {
  it("re-applying equal or identical overlays never refetches", async () => {
    const overlays: ColumnOverlay<Row>[] = [{ id: "amount", header: "Amount" }];
    const h = createFetchHarness({
      adapter: adapter(),
      getRowId: (r) => r.id,
      columns: overlays,
    });
    await h.settle();
    h.adapter.resetCalls();

    expect(h.grid.setColumnOverlays(overlays).ok).toBe(true);
    expect(h.grid.setColumnOverlays([{ id: "amount", header: "Amount" }]).ok).toBe(true);
    expect(h.grid.setColumnOverlays([{ id: "amount", header: "Total" }]).ok).toBe(true);
    await h.settle();
    await h.advance(1_000);
    expectRequests(h.adapter, { rows: 0, groups: 0, reasons: [] });
    expect(h.grid.getNormalizedColumns().find((c) => c.id === "amount")).toMatchObject({
      overlay: { header: "Total" },
    });
    h.destroy();
  });

  it("keeps the normalized column list referentially stable until overlays change", async () => {
    const h = createFetchHarness({ adapter: adapter(), getRowId: (r) => r.id });
    await h.settle();
    const first = h.grid.getNormalizedColumns();
    h.grid.setColumnWidth("amount", 200);
    expect(h.grid.getNormalizedColumns()).toBe(first);
    h.grid.setColumnOverlays([{ id: "amount", header: "Amount" }]);
    expect(h.grid.getNormalizedColumns()).not.toBe(first);
    h.destroy();
  });
});

describe("T-FD-03 resize / reorder / pin / hide cause 0 fetches", () => {
  it("updates the column layout and fetches nothing", async () => {
    const h = createFetchHarness({ adapter: adapter(), getRowId: (r) => r.id });
    await h.settle();
    h.adapter.resetCalls();

    h.grid.setColumnWidth("amount", 240);
    expect(h.grid.getSnapshot().columnLayout.widths.amount).toBe(240);
    h.grid.setColumnOrder(["region", "amount"]);
    expect(h.grid.getState().columns.order).toEqual(["region", "amount"]);
    h.grid.setColumnPinning("region", "start");
    expect(h.grid.getSnapshot().columnLayout.visibleStart.map((c) => c.id)).toEqual(["region"]);
    h.grid.setColumnVisibility("amount", false);
    expect(h.grid.getState().columns.hidden).toEqual(["amount"]);
    h.grid.setColumnVisibility("amount", true);
    await h.settle();
    await h.advance(1_000);
    expectRequests(h.adapter, { rows: 0, groups: 0, reasons: [] });
    h.destroy();
  });

  it("rejects hiding the last visible column without touching state", async () => {
    const h = createFetchHarness({ adapter: adapter(), getRowId: (r) => r.id });
    await h.settle();
    h.grid.setColumnVisibility("amount", false);
    const result = h.grid.setColumnVisibility("region", false);
    expect(result.ok).toBe(false);
    expect(h.grid.getState().columns.hidden).toEqual(["amount"]);
    h.destroy();
  });
});

describe("T-FD-12 locale / messages cause 0 fetches", () => {
  it("setLocale and setMessages reformat without a fetch", async () => {
    const h = createFetchHarness({
      adapter: adapter(),
      getRowId: (r) => r.id,
      locale: "en-US",
    });
    await h.settle();
    h.adapter.resetCalls();
    expect(h.grid.getFormattedCellValue("0", "amount")).toBe("1,234.5");
    expect(h.grid.setLocale("de-DE").ok).toBe(true);
    expect(h.grid.getFormattedCellValue("0", "amount")).toBe("1.234,5");
    expect(h.grid.getSnapshot().locale).toBe("de-DE");
    expect(h.grid.setMessages({}).ok).toBe(true);
    expect(h.grid.setLocale("").ok).toBe(false);
    await h.settle();
    await h.advance(1_000);
    expectRequests(h.adapter, { rows: 0, groups: 0, reasons: [] });
    h.destroy();
  });
});

/** Column values on a stub context, to observe the per-grid formatter cache directly. */
const standalone = (numberFormat: Intl.NumberFormatOptions) => {
  const cells = { notifyAllCells: vi.fn(), notifyAllRows: vi.fn() };
  const stub = {
    columns: schema,
    capabilities: {},
    getRows: () => Promise.reject(new Error("unused")),
  } as unknown as Adapter<Row>;
  const ctx = {
    adapter: () => stub,
    capabilities: () => stub.capabilities,
    schema: () => stub.columns,
    getRowId: (r: Row) => r.id,
    scheduler: createManualScheduler(),
    diagnostics: createDiagnostics(),
    events: createGridEventChannels<Row>(),
    isLive: () => true,
    named: () => undefined,
  } as GridContext<Row>;
  const store: ColumnValuesStore<Row> = {
    update: () => {},
    mutate: () => {},
    ...cells,
  };
  const result = createColumnValues<Row>({
    ctx,
    overlays: [{ id: "amount", numberFormat }],
    locale: "en-US",
    now: () => 0,
    messages: {},
    store,
    projection: () => ({
      row: (id) => rows.find((r) => r.id === id),
      project: (snapshot) => snapshot,
    }),
    isDestroyed: () => false,
    stateRefs: () => ({ sortIds: [], filterIds: [], groupIds: [], aggIds: [] }),
  });
  if (!result.ok) throw new Error(result.error.message);
  return { values: result.value, cells };
};

describe("T-FD-12 per-grid formatter cache", () => {
  it("one grid's setLocale does not clear another grid's formatters", () => {
    // The same options object on purpose: a shared module-level cache would be shared too.
    const numberFormat: Intl.NumberFormatOptions = { maximumFractionDigits: 1 };
    const a = standalone(numberFormat);
    const b = standalone(numberFormat);
    const row = rows[0]!;

    expect(a.values.format(row, "amount")).toBe("1,234.5");
    expect(b.values.format(row, "amount")).toBe("1,234.5");
    const bFormatters = b.values.formatters.get("en-US|false")?.get(numberFormat);
    expect(bFormatters).toBeDefined();
    expect(a.values.formatters.get("en-US|false")?.get(numberFormat)).not.toBe(bFormatters);

    expect(a.values.api.setLocale("de-DE").ok).toBe(true);
    // A dropped its own formatters; B kept the very same cached instances.
    expect(a.values.formatters.get("en-US|false")?.get(numberFormat)).toBeUndefined();
    expect(b.values.formatters.get("en-US|false")?.get(numberFormat)).toBe(bFormatters);
    expect(b.values.format(row, "amount")).toBe("1,234.5");
    expect(a.values.format(row, "amount")).toBe("1.234,5");
    expect(a.cells.notifyAllCells).toHaveBeenCalledTimes(1);
    expect(b.cells.notifyAllCells).not.toHaveBeenCalled();
  });

  it("reuses the cached formatter per (options, locale) across cells", () => {
    const numberFormat: Intl.NumberFormatOptions = { maximumFractionDigits: 2 };
    const { values } = standalone(numberFormat);
    values.format(rows[0]!, "amount");
    const cached = values.formatters.get("en-US|false")?.get(numberFormat);
    expect(cached).toBeInstanceOf(Intl.NumberFormat);
    values.format(rows[1]!, "amount");
    expect(values.formatters.get("en-US|false")?.get(numberFormat)).toBe(cached);
  });
});
