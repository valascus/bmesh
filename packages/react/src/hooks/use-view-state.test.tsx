// @vitest-environment happy-dom

import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { InMemoryAdapter, Sel, createGrid, viewState } from "@bmesh/core";
import { useGridApi } from "./use-grid-api";
import { useViewState } from "./use-view-state";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

interface Row {
  id: string;
  amount: number;
  account: string;
}

const rows: Row[] = Array.from({ length: 50 }, (_, i) => ({
  id: String(i),
  amount: i,
  account: i % 2 === 0 ? "Cash" : "Revenue",
}));
const getRowId = (row: Row): string => row.id;

const makeAdapter = (): InMemoryAdapter<Row> =>
  new InMemoryAdapter<Row>({
    rows,
    columns: [
      { id: "amount", field: "amount", type: "number" },
      { id: "account", field: "account", type: "string" },
    ],
    getRowId,
  });

const makeGrid = () =>
  createGrid<Row>({ adapter: makeAdapter(), getRowId, enabled: false, viewState: viewState() });

describe("useViewState", () => {
  it("exposes the current and default view and tracks isDirty", () => {
    const api = makeGrid();
    const { result } = renderHook(() => useViewState(api));
    expect(result.current.viewState!).toBe(api.getViewState());
    expect(result.current.defaultViewState).toEqual(api.getDefaultViewState());
    expect(result.current.isDirty).toBe(false);

    act(() => {
      result.current.apply({
        ...result.current.viewState!,
        sort: [{ columnId: "amount", direction: "desc" }],
      });
    });
    expect(result.current.viewState!.sort).toEqual([{ columnId: "amount", direction: "desc" }]);
    expect(result.current.isDirty).toBe(true);

    act(() => {
      result.current.reset();
    });
    expect(result.current.viewState!).toEqual(result.current.defaultViewState);
    expect(result.current.isDirty).toBe(false);
    api.destroy();
  });

  it("re-renders 0 times on scroll/viewport changes and once per applyViewState", () => {
    const api = makeGrid();
    let renders = 0;
    const { result } = renderHook(() => {
      renders += 1;
      return useViewState(api);
    });
    const initialRenders = renders;
    let gridNotifications = 0;
    api.subscribe(() => {
      gridNotifications += 1;
    });
    api.subscribeViewport(() => {
      gridNotifications += 1;
    });

    act(() => {
      api.setViewport({ scrollTop: 400, containerHeight: 300 });
      api.setViewport({ scrollTop: 800 });
      api.setSelection(Sel.fromIds(["1"]));
    });
    expect(gridNotifications).toBeGreaterThan(0);
    expect(renders).toBe(initialRenders);

    act(() => {
      result.current.apply({
        ...result.current.viewState!,
        columns: { ...result.current.viewState!.columns, widths: { amount: 200 } },
        groupBy: [{ columnId: "account" }],
      });
    });
    expect(renders).toBe(initialRenders + 1);

    // Re-applying the same view is a no-op: no re-render.
    act(() => {
      result.current.apply(result.current.viewState!);
    });
    expect(renders).toBe(initialRenders + 1);
    api.destroy();
  });

  it("applies a view without rebuilding the grid (api identity unchanged)", () => {
    const adapter = makeAdapter();
    const { result } = renderHook(() => {
      const api = useGridApi<Row>({ adapter, getRowId, enabled: false, viewState: viewState() });
      return { api, view: useViewState(api) };
    });
    const apiBefore = result.current.api;
    act(() => {
      result.current.view.apply({
        ...result.current.view.viewState!,
        sort: [{ columnId: "amount", direction: "desc" }],
        filters: { account: { op: "eq", value: "Cash" } },
      });
    });
    expect(result.current.api).toBe(apiBefore);
    expect(result.current.view.viewState!.filters).toEqual({
      account: { op: "eq", value: "Cash" },
    });
  });

  it("T-VS-18 gives no view for a grid without the option", () => {
    const api = createGrid<Row>({ adapter: makeAdapter(), getRowId, enabled: false });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { result } = renderHook(() => useViewState(api));
    expect(result.current).toMatchObject({
      viewState: undefined,
      defaultViewState: undefined,
      isDirty: false,
    });
    vi.restoreAllMocks();
  });

  it("T-VS-18 an inline option is applied once; a view that loads late is not ignored in silence", async () => {
    const adapter = makeAdapter();
    const getRows = vi.spyOn(adapter, "getRows");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const saved = {
      ...makeGrid().getViewState(),
      sort: [{ columnId: "amount", direction: "desc" }],
    };
    const { result, rerender } = renderHook(
      ({ initial }: { initial: unknown }) =>
        useGridApi<Row>({
          adapter,
          getRowId,
          deferUntilSized: false,
          viewState: viewState({ initial }),
        }),
      { initialProps: { initial: structuredClone(saved) as unknown } },
    );
    const api = result.current;
    rerender({ initial: structuredClone(saved) });
    rerender({ initial: structuredClone(saved) });
    expect(result.current).toBe(api);
    await act(() =>
      vi.waitFor(() => expect(api.getSnapshot().rows.length).toBeGreaterThan(0), 5_000),
    );
    expect(getRows).toHaveBeenCalledTimes(1);
    expect(getRows.mock.calls[0]![0].sort).toEqual([{ field: "amount", direction: "desc" }]);
    expect(warn).not.toHaveBeenCalled();

    act(() => void api.setSort([]));
    rerender({ initial: { ...saved, sort: [] } });
    rerender({ initial: { ...saved, sort: [] } });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toContain("option-ignored:viewState");
    expect(warn.mock.calls[0]![0]).toContain("applyViewState");
    vi.restoreAllMocks();
  });
});
