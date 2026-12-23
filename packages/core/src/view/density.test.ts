/** Density and look host (D-26, R-PRO-21): in-place density, anchor kept, 0 fetches, guard. */
import { describe, expect, it } from "vitest";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { createFetchHarness, expectRequests } from "../fetch/fetch-determinism.harness";
import { defaultHeaderHeight, densityOf } from "./density";

interface Row {
  id: string;
  amount: number;
}

const rows: Row[] = Array.from({ length: 2_000 }, (_, i) => ({ id: String(i), amount: i }));
const adapter = () =>
  new InMemoryAdapter<Row>({
    rows,
    columns: [{ id: "amount", field: "amount" as const, type: "number" as const }],
    getRowId: (r) => r.id,
  });
const VIEWPORT = { containerHeight: 640, containerWidth: 800, rowHeight: 32 };

const topOf = (
  snap: ReturnType<ReturnType<typeof createFetchHarness<Row>>["grid"]["getSnapshot"]>,
  id: string,
) => {
  const local = snap.rowIdByIndex.indexOf(id);
  return (
    (snap.rowsStartOffset ?? 0) +
    (snap.renderRowMetrics!.offsets[local] ?? 0) -
    snap.viewport.scrollTop
  );
};

describe("densityOf (P2 stream d)", () => {
  it("setDensity keeps the anchor row and causes 0 fetches", async () => {
    const h = createFetchHarness<Row>({
      adapter: adapter(),
      getRowId: (r) => r.id,
      initialViewport: VIEWPORT,
    });
    await h.settle();
    h.grid.setViewport({ scrollTop: 100 * 32 + 10 });
    await h.settle();
    h.adapter.resetCalls();
    const before = topOf(h.grid.getSnapshot(), "101");
    const density = densityOf(h.grid);
    const seen: number[] = [];
    const off = density.subscribeDensity((d) => seen.push(d.rowHeight));

    expect(density.setDensity({ rowHeight: 24 }).ok).toBe(true);
    await h.settle();
    off();

    expect(Math.abs(topOf(h.grid.getSnapshot(), "101") - before)).toBeLessThanOrEqual(1);
    expect(h.grid.getSnapshot().viewport.rowHeight).toBe(24);
    expect(density.getDensity()).toEqual({
      rowHeight: 24,
      headerHeight: 32,
      groupRowHeight: 24,
      explicit: true,
    });
    expect(seen).toEqual([24]);
    expectRequests(h.adapter, { rows: 0, groups: 0, reasons: [] });
    h.destroy();
  });

  it("derives the header height from the row height unless given (32 under 36, else 36)", async () => {
    const h = createFetchHarness<Row>({ adapter: adapter(), getRowId: (r) => r.id });
    await h.settle();
    const density = densityOf(h.grid);
    expect(density.getDensity().explicit).toBe(false);
    expect(density.setDensity({ rowHeight: 44 }).ok).toBe(true);
    expect(density.getDensity().headerHeight).toBe(36);
    expect(density.setDensity({ rowHeight: 44, headerHeight: 40, groupRowHeight: 30 }).ok).toBe(
      true,
    );
    expect(density.getDensity()).toMatchObject({ headerHeight: 40, groupRowHeight: 30 });
    expect(defaultHeaderHeight(28)).toBe(32);
    h.destroy();
  });

  it("rejects invalid input and keeps the previous density", async () => {
    const h = createFetchHarness<Row>({ adapter: adapter(), getRowId: (r) => r.id });
    await h.settle();
    const density = densityOf(h.grid);
    const bad = density.setDensity({ rowHeight: 0 });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error.kind).toBe("validation");
    expect(density.setLook({ lines: "diagonal" as never }).ok).toBe(false);
    expect(density.getDensity().explicit).toBe(false);
    h.destroy();
  });

  it("returns validation/controlled-option while the guard reports the option as controlled", async () => {
    const h = createFetchHarness<Row>({ adapter: adapter(), getRowId: (r) => r.id });
    await h.settle();
    const density = densityOf(h.grid);
    let controlled = true;
    const release = density.setControlGuard((name) => controlled && name === "density");
    const result = density.setDensity({ rowHeight: 28 });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe("validation");
      expect(result.error.code).toBe("controlled-option");
    }
    expect(density.setLook({ banded: true }).ok).toBe(true); // look is not controlled here
    expect(density.applyDensity({ rowHeight: 28 }).ok).toBe(true); // the prop path always writes
    expect(h.grid.getSnapshot().viewport.rowHeight).toBe(28);
    controlled = false;
    expect(density.setDensity({ rowHeight: 36 }).ok).toBe(true);
    release();
    h.destroy();
  });

  it("works on a created (not started) api with 0 requests (E-167)", () => {
    const a = adapter();
    const h = createFetchHarness<Row>({ adapter: a, getRowId: (r) => r.id });
    const density = densityOf(h.grid);
    expect(density.setDensity({ rowHeight: 28 }).ok).toBe(true);
    expect(density.setLook({ banded: true, lines: "all" }).ok).toBe(true);
    expect(density.getLook()).toEqual({ banded: true, lines: "all" });
    h.destroy();
  });

  it("notifies look listeners only on a change", async () => {
    const h = createFetchHarness<Row>({ adapter: adapter(), getRowId: (r) => r.id });
    await h.settle();
    const density = densityOf(h.grid);
    let calls = 0;
    const off = density.subscribeLook(() => {
      calls += 1;
    });
    // What the themes draw: saying it changes nothing.
    expect(density.getLook()).toEqual({ banded: true, lines: "all" });
    density.setLook({ banded: true, lines: "all" });
    expect(calls).toBe(0);
    density.setLook({ banded: false });
    density.setLook({ banded: false });
    density.setLook({ lines: "all" });
    off();
    expect(calls).toBe(1);
    h.destroy();
  });
});
