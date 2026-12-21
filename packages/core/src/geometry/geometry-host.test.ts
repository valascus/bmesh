import { describe, expect, it, vi } from "vitest";
import type { GridApi } from "../grid/grid-api";
import {
  createGeometryHost,
  type GeometryMeasurements,
  type GeometryProvider,
} from "./geometry-host";

const col = (id: string) => ({ id }) as never;

const makeApi = (over: { scrollTop?: number; scrollLeft?: number } = {}) => {
  const rows = [{ rowId: "a" }, { rowId: "b" }, { rowId: "c" }];
  const snapshot = {
    rows,
    rowsStartIndex: 10,
    renderRowMetrics: undefined,
    viewport: {
      scrollTop: over.scrollTop ?? 0,
      scrollLeft: over.scrollLeft ?? 0,
      containerHeight: 300,
      containerWidth: 500,
      rowHeight: 30,
    },
    columnLayout: {
      visibleStart: [col("sel")],
      visibleMain: [col("name"), col("amount"), col("far")],
      visibleEnd: [col("actions")],
      hidden: [col("secret")],
      widths: { sel: 40, name: 200, amount: 100, far: 400, actions: 60, secret: 80 },
      totalWidth: 800,
    },
  };
  const scrollToRow = vi.fn(() => ({ ok: true as const, value: undefined }));
  const api = {
    getSnapshot: () => snapshot,
    getRenderRow: (id: string) => rows.find((row) => row.rowId === id),
    scrollToRow,
  } as unknown as GridApi<unknown>;
  return { api, scrollToRow };
};

const measurements = (bodyWidth = 500): GeometryMeasurements => ({
  header: { x: 0, y: 40, width: bodyWidth, height: 32 },
  body: { x: 0, y: 72, width: bodyWidth, height: 300 },
  footer: undefined,
  topBand: undefined,
  scrollbar: { vertical: 0, horizontal: 0 },
});

const provider = (m: () => GeometryMeasurements, left = 0): GeometryProvider => ({
  measure: m,
  rowElement: () => null,
  cellElement: () => null,
  setScrollLeft: vi.fn(),
  scrollLeft: () => left,
});

describe("geometry host (§7.8)", () => {
  it("T-CP-04 derives column and row rects from state plus the attached measurements", () => {
    const { api } = makeApi({ scrollTop: 300 });
    const host = createGeometryHost(api);
    host.attach(provider(() => measurements()));
    const layout = host.getLayout();
    expect(layout.pinnedStartWidth).toBe(40);
    expect(layout.pinnedEndWidth).toBe(60);
    expect(layout.headerHeight).toBe(32);
    expect(host.getColumnRect("sel")).toEqual({ x: 0, y: 40, width: 40, height: 332 });
    expect(host.getColumnRect("name")).toEqual({ x: 40, y: 40, width: 200, height: 332 });
    expect(host.getColumnRect("actions")).toEqual({ x: 440, y: 40, width: 60, height: 332 });
    expect(host.getColumnRect("secret")).toBeUndefined();
    // "far" starts at 340 and is partly visible; scrolled past it, it is outside the window.
    expect(host.getColumnRect("far")?.x).toBe(340);
    // Row "b" is model index 11 → offset 330, body-relative y = 330 - 300.
    expect(host.getRowRect("b")).toEqual({ x: 0, y: 72 + 30, width: 500, height: 30 });
    expect(host.getRowRect("zzz")).toBeUndefined();
  });

  it("T-CP-04 onLayout fires only when a layout value changed", () => {
    const { api } = makeApi();
    const host = createGeometryHost(api);
    let width = 500;
    host.attach(provider(() => measurements(width)));
    const seen: number[] = [];
    host.onLayout((layout) => seen.push(layout.body.width));
    host.notifyLayout();
    host.notifyLayout();
    width = 640;
    host.notifyLayout();
    host.notifyLayout();
    expect(seen).toEqual([500, 640]);
  });

  it("T-CP-04 a column scrolled out of the main window has no rect", () => {
    const { api } = makeApi();
    const host = createGeometryHost(api);
    host.attach(provider(() => measurements(), 1_000));
    expect(host.getColumnRect("name")).toBeUndefined();
    expect(host.getScrollLeft()).toBe(1_000);
  });

  it("T-CP-04 scrollToRow of a non-resident id is not-found and never scrolls", async () => {
    const { api, scrollToRow } = makeApi();
    const host = createGeometryHost(api);
    const missing = await host.scrollToRow("nope");
    expect(missing.ok).toBe(false);
    expect(!missing.ok && missing.error.kind).toBe("not-found");
    expect(scrollToRow).not.toHaveBeenCalled();
    expect((await host.scrollToRow("a", { align: "nearest" })).ok).toBe(true);
    expect(scrollToRow).toHaveBeenCalledWith("a", { align: "auto" });
  });

  it("setScrollLeft forwards the origin; elements are null without a provider", () => {
    const { api } = makeApi();
    const host = createGeometryHost(api);
    expect(host.getRowElement("a")).toBeNull();
    const p = provider(() => measurements());
    const detach = host.attach(p);
    host.setScrollLeft(120, { origin: "link" });
    host.setScrollLeft(-5);
    expect(p.setScrollLeft).toHaveBeenNthCalledWith(1, 120, "link");
    expect(p.setScrollLeft).toHaveBeenNthCalledWith(2, 0, "api");
    detach();
    expect(host.getLayout().body.width).toBe(0);
  });
});
