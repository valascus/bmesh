// @vitest-environment happy-dom

import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { InMemoryAdapter } from "@hbfs-grid/core";
import { useGridApi } from "./use-grid-api";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

interface Row {
  id: string;
  amount: number;
}

const rows: Row[] = Array.from({ length: 10 }, (_, i) => ({ id: String(i), amount: i }));
const getRowId = (row: Row): string => row.id;

const makeAdapter = (): InMemoryAdapter<Row> =>
  new InMemoryAdapter<Row>({
    rows,
    columns: [{ id: "amount", field: "amount", type: "number" }],
    getRowId,
  });

describe("useGridApi", () => {
  it("returns a stable GridApi across renders with the same grid identity", () => {
    const adapter = makeAdapter();
    const { result, rerender } = renderHook(
      ({ adapter: nextAdapter }) => useGridApi<Row>({ adapter: nextAdapter, getRowId }),
      { initialProps: { adapter } },
    );
    const first = result.current;

    rerender({ adapter });

    expect(result.current).toBe(first);
  });

  it("constructs an inert grid during render and starts it only after commit", async () => {
    const adapter = makeAdapter();
    let renderQueryStateKind = "";

    renderHook(
      () => {
        const api = useGridApi<Row>({ adapter, getRowId });
        renderQueryStateKind = api.getSnapshot().queryState.kind;
        return api;
      },
      { initialProps: undefined },
    );

    expect(renderQueryStateKind).toBe("idle");
  });

  it("honors enabled false by not auto-starting after commit", async () => {
    const adapter = makeAdapter();
    const { result } = renderHook(() => useGridApi<Row>({ adapter, getRowId, enabled: false }), {
      initialProps: undefined,
    });

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });

    expect(result.current.getSnapshot().queryState.kind).toBe("idle");
  });

  it("recreates the GridApi when adapter identity changes and destroys the old one", () => {
    const adapterA = makeAdapter();
    const { result, rerender } = renderHook(
      ({ adapter }) => useGridApi<Row>({ adapter, getRowId }),
      { initialProps: { adapter: adapterA } },
    );
    const first = result.current;
    const adapterB = makeAdapter();

    rerender({ adapter: adapterB });

    expect(result.current).not.toBe(first);
    const lifecycle = first.start();
    expect(lifecycle.ok).toBe(false);
    if (!lifecycle.ok) expect(lifecycle.error.kind).toBe("lifecycle");
  });

  it("recreates the GridApi when getRowId identity changes", () => {
    const adapter = makeAdapter();
    const getRowIdA = (row: Row): string => row.id;
    const getRowIdB = (row: Row): string => row.id;
    const { result, rerender } = renderHook(
      ({ getRowId }) => useGridApi<Row>({ adapter, getRowId }),
      { initialProps: { getRowId: getRowIdA } },
    );
    const first = result.current;

    rerender({ getRowId: getRowIdB });

    expect(result.current).not.toBe(first);
  });

  it("recreates the GridApi when columns identity changes", () => {
    const adapter = makeAdapter();
    const columnsA = [
      { id: "computed", type: "custom" as const, valueGetter: (row: Row) => row.amount },
    ];
    const columnsB = [
      { id: "computed", type: "custom" as const, valueGetter: (row: Row) => row.amount },
    ];
    const { result, rerender } = renderHook(
      ({ columns }) => useGridApi<Row>({ adapter, getRowId, columns }),
      { initialProps: { columns: columnsA } },
    );
    const first = result.current;

    rerender({ columns: columnsB });

    expect(result.current).not.toBe(first);
  });

  it("recreates the GridApi when initialState identity changes", () => {
    const adapter = makeAdapter();
    const initialStateA = {
      version: 1,
      columns: { order: [], widths: {}, hidden: [], pinned: {} },
      sort: [],
      expandedGroups: [],
      expandedDetail: [],
      selection: { kind: "explicit", rowIds: [] },
    } as const;
    const initialStateB = {
      version: 1,
      columns: { order: [], widths: {}, hidden: [], pinned: {} },
      sort: [],
      expandedGroups: [],
      expandedDetail: [],
      selection: { kind: "explicit", rowIds: [] },
    } as const;
    const { result, rerender } = renderHook(
      ({ initialState }) => useGridApi<Row>({ adapter, getRowId, initialState }),
      { initialProps: { initialState: initialStateA } },
    );
    const first = result.current;

    rerender({ initialState: initialStateB });

    expect(result.current).not.toBe(first);
  });

  it("destroys the GridApi on unmount", () => {
    const adapter = makeAdapter();
    const { result, unmount } = renderHook(() => useGridApi<Row>({ adapter, getRowId }), {
      initialProps: undefined,
    });
    const api = result.current;

    unmount();

    const lifecycle = api.refetch();
    expect(lifecycle.ok).toBe(false);
    if (!lifecycle.ok) expect(lifecycle.error.kind).toBe("lifecycle");
  });
});
