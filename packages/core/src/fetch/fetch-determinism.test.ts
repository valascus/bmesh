import { describe, expect, it } from "vitest";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { createFetchHarness, expectRequests } from "./fetch-determinism.harness";

interface Row {
  id: string;
  amount: number;
  region: string;
}

const rows: Row[] = Array.from({ length: 2_000 }, (_, i) => ({
  id: String(i),
  amount: i,
  region: i % 2 === 0 ? "EU" : "US",
}));

const adapter = () =>
  new InMemoryAdapter<Row>({
    rows,
    columns: [
      { id: "amount", field: "amount", type: "number" },
      { id: "region", field: "region", type: "string" },
    ],
    getRowId: (r) => r.id,
  });

describe("fetch determinism harness (P1.0 smoke)", () => {
  it("mount issues exactly one initial row request", async () => {
    const h = createFetchHarness({ adapter: adapter(), getRowId: (r) => r.id });
    await h.settle();
    expect(h.grid.getSnapshot().queryState.kind).toBe("success");
    expectRequests(h.adapter, { rows: 1, groups: 0, reasons: ["initial"] });
    h.destroy();
  });

  it("a scroll inside the loaded block and column-only changes fetch nothing", async () => {
    const h = createFetchHarness({ adapter: adapter(), getRowId: (r) => r.id });
    await h.settle();
    h.adapter.resetCalls();
    h.grid.setViewport({ scrollTop: 32 * 5 });
    h.grid.setColumnWidth("amount", 200);
    h.grid.setColumnVisibility("region", false);
    h.grid.setColumnOrder(["region", "amount"]);
    await h.settle();
    expectRequests(h.adapter, { rows: 0, groups: 0, reasons: [] });
    h.destroy();
  });

  it("a sort change issues one query-changed request", async () => {
    const h = createFetchHarness({ adapter: adapter(), getRowId: (r) => r.id });
    await h.settle();
    h.adapter.resetCalls();
    h.grid.setSort([{ field: "amount", direction: "desc" }]);
    await h.settle();
    expectRequests(h.adapter, { rows: 1, reasons: ["query-changed:sort"] });
    h.destroy();
  });

  it("a debounced filter change issues one request after the debounce", async () => {
    const h = createFetchHarness({ adapter: adapter(), getRowId: (r) => r.id });
    await h.settle();
    h.adapter.resetCalls();
    h.grid.setColumnFilter("region", { op: "eq", value: "EU" });
    await h.settle();
    expectRequests(h.adapter, { rows: 0 });
    await h.advance(150);
    expectRequests(h.adapter, { rows: 1, reasons: ["query-changed:filter"] });
    h.destroy();
  });

  it("refetch and invalidate each issue one request with their reason", async () => {
    const h = createFetchHarness({ adapter: adapter(), getRowId: (r) => r.id });
    await h.settle();
    h.adapter.resetCalls();
    h.grid.refetch();
    await h.settle();
    expectRequests(h.adapter, { rows: 1, reasons: ["refresh:reset"] });
    h.grid.invalidate("test");
    await h.settle();
    expectRequests(h.adapter, { rows: 1, reasons: ["invalidate:adapter"] });
    h.destroy();
  });

  it("expanding a group issues at most one group request", async () => {
    const h = createFetchHarness({
      adapter: adapter(),
      getRowId: (r) => r.id,
      initialState: {
        version: 3,
        columns: { order: [], widths: {}, hidden: [], pinned: {} },
        sort: [],
        groupBy: [{ field: "region" }],
        expandedGroups: [],
        expandedDetail: [],
        selection: { kind: "explicit", rowIds: [] },
      },
    });
    await h.settle();
    // Baseline as of P1.0 (behaviour unchanged): a grouped mount plans one extra `window` request
    // after the initial block. Recorded here so the fetch streams see the change when they fix it.
    expectRequests(h.adapter, { rows: 2, groups: 0, reasons: ["initial", "window:down"] });
    const firstGroup = h.grid.getSnapshot().rows.find((r) => r.kind === "group");
    expect(firstGroup).toBeDefined();
    if (firstGroup?.kind !== "group") return;
    // The in-memory adapter may inline the children; then the expand needs no request.
    const childrenLoaded = firstGroup.group.children !== undefined;
    expect(h.grid.toggleGroup(firstGroup.group.id).ok).toBe(true);
    await h.settle();
    expectRequests(
      h.adapter,
      childrenLoaded
        ? { rows: 0, groups: 0, reasons: [] }
        : { rows: 0, groups: 1, reasonKinds: ["group-expand"] },
    );
    h.destroy();
  });
});
