import { Sel, toggleGroupSelection } from "@bmesh/core";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { makeAdapter, makeGrid, settle } from "./test-grouped-grid";
import { useSelectionBanner } from "./use-selection-banner";

afterEach(() => cleanup());

const makeApi = (overrides: Record<string, unknown> = {}) => {
  const snapshot = {
    selection: Sel.fromIds(["0", "1"]),
    totalCount: 1000,
    rowIdByIndex: ["0", "1"],
    messages: {},
    ...overrides,
  };
  return {
    getSnapshot: () => snapshot,
    getCapabilities: () => ({ selectAllAcrossPages: true, totalCount: "exact" }),
    subscribe: () => () => {},
    selectAllMatching: () => ({ ok: true as const, value: undefined }),
    getSelectionCount: () => ({ value: 2, precision: "exact" }),
    clearSelection: () => {},
  } as never;
};

describe("useSelectionBanner", () => {
  it("offers select-all with exact copy when totalCount precision is exact", () => {
    const { result } = renderHook(() => useSelectionBanner(makeApi()));
    expect(result.current.visible).toBe(true);
    expect(result.current.selectAllLabel).toBe("Select all 1000");
    expect(result.current.selectedAggregates).toBeUndefined();
  });

  it("uses approximate copy (~{M}) when precision is approximate", () => {
    const api = makeApi();
    (api as { getCapabilities: () => unknown }).getCapabilities = () => ({
      selectAllAcrossPages: true,
      totalCount: "approximate",
    });
    (api as { getSelectionCount: () => unknown }).getSelectionCount = () => ({
      value: 900,
      precision: "approximate",
    });
    const { result } = renderHook(() => useSelectionBanner(api));
    expect(result.current.selectAllLabel).toBe("Select all ~1000");
    expect(result.current.selectedCountPrecision).toBe("approximate");
  });

  it("uses generic copy (Select all matching rows) when precision is none", () => {
    const api = makeApi({ totalCount: undefined });
    (api as { getCapabilities: () => unknown }).getCapabilities = () => ({
      selectAllAcrossPages: true,
      totalCount: "none",
    });
    (api as { getSelectionCount: () => unknown }).getSelectionCount = () => ({
      value: 0,
      precision: "unknown",
    });
    const { result } = renderHook(() => useSelectionBanner(api));
    expect(result.current.selectAllLabel).toBe("Select all matching rows");
    expect(result.current.selectedCountPrecision).toBe("none");
  });

  it("is not visible without the selectAllAcrossPages capability", () => {
    const api = makeApi();
    (api as { getCapabilities: () => unknown }).getCapabilities = () => ({
      selectAllAcrossPages: false,
      totalCount: "exact",
    });
    const { result } = renderHook(() => useSelectionBanner(api));
    expect(result.current.visible).toBe(false);
  });

  it("reports isAllMatching and a Clear action when already escalated", () => {
    const api = makeApi({
      selection: Sel.selectAll(Sel.empty({}, [])),
    });
    const { result } = renderHook(() => useSelectionBanner(api));
    expect(result.current.isAllMatching).toBe(true);
    expect(result.current.visible).toBe(true);
  });

  it("T-SL-66 the banner does not call an approximate count exact", async () => {
    const api = makeGrid(makeAdapter());
    await settle();
    act(() => {
      api.selectAllMatching();
      api.deselectRows(["r30"]); // its group is not known yet
    });
    expect(api.getSelectionCount().precision).toBe("approximate");
    const { result } = renderHook(() => useSelectionBanner(api));
    expect(result.current.selectedCountPrecision).toBe("approximate");
    api.destroy();
  });

  it("T-SL-68 after a row was unticked it says how many, not that all are selected", async () => {
    const api = makeGrid(makeAdapter());
    api.setGroupBy([]);
    await settle();
    act(() => {
      api.selectAllMatching();
      api.deselectRows(["r3"]);
    });
    const { result } = renderHook(() => useSelectionBanner(api));
    expect(result.current).toMatchObject({
      visible: true,
      isAllMatching: false,
      selectedCount: 39,
      selectedCountPrecision: "exact",
    });
    api.destroy();
  });

  it("T-SL-66 a ticked group that the server does not count has no number", async () => {
    const api = makeGrid(makeAdapter(false));
    await settle();
    const group = api.getSnapshot().rows.find((r) => r.kind === "group")!;
    act(() => void toggleGroupSelection(api, group.rowId, "all"));
    const { result } = renderHook(() => useSelectionBanner(api));
    expect(result.current.selectedCount).toBeUndefined();
    expect(result.current.selectedCountPrecision).toBe("none");
    api.destroy();
  });
});

describe("useSelectionBanner renders", () => {
  it("does not render for a change that it does not show", async () => {
    const api = makeGrid(makeAdapter());
    let renders = 0;
    const { result } = renderHook(() => {
      renders += 1;
      return useSelectionBanner(api);
    });
    await act(async () => api.start());
    await settle();
    act(() => void api.setSelection(Sel.fromIds(["r0"])));
    expect(result.current.visible).toBe(true);
    const before = renders;
    act(() => void api.setColumnWidth("ccy", 200));
    act(() => void api.setColumnWidth("id", 220));
    await settle();
    expect(renders).toBe(before);
    act(() => void api.setSelection(Sel.fromIds(["r0", "r2"])));
    expect(result.current.selectedCount).toBe(2);
    api.destroy();
  });
});
