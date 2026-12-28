// @vitest-environment happy-dom

import { Sel } from "@bmesh/core";
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { InMemoryAdapter } from "@bmesh/core";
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

  it("keeps the GridApi and swaps in place when adapter identity changes (D-4)", () => {
    const adapterA = makeAdapter();
    const { result, rerender } = renderHook(
      ({ adapter }) => useGridApi<Row>({ adapter, getRowId }),
      { initialProps: { adapter: adapterA } },
    );
    const first = result.current;

    rerender({ adapter: makeAdapter() });

    expect(result.current).toBe(first);
    expect(first.status).toBe("running");
  });

  it("keeps the GridApi when columns or initialState identity changes", () => {
    const adapter = makeAdapter();
    const makeColumns = () => [
      { id: "computed", type: "custom" as const, valueGetter: (row: Row) => row.amount },
    ];
    const makeState = () =>
      ({
        version: 3,
        columns: { order: [], widths: {}, hidden: [], pinned: {} },
        sort: [],
        expandedGroups: [],
        expandedDetail: [],
        selection: Sel.serialize(Sel.empty({}, [])),
      }) as const;
    const { result, rerender } = renderHook(
      ({ columns, initialState }) => useGridApi<Row>({ adapter, getRowId, columns, initialState }),
      { initialProps: { columns: makeColumns(), initialState: makeState() } },
    );
    const first = result.current;

    rerender({ columns: makeColumns(), initialState: makeState() });

    expect(result.current).toBe(first);
  });

  it("recreates the GridApi only when gridKey changes", async () => {
    const adapter = makeAdapter();
    const { result, rerender } = renderHook(
      ({ gridKey }) => useGridApi<Row>({ adapter, getRowId, gridKey }),
      { initialProps: { gridKey: "a" } },
    );
    const first = result.current;

    rerender({ gridKey: "b" });
    await act(async () => {
      await Promise.resolve();
    });

    expect(result.current).not.toBe(first);
    expect(first.status).toBe("destroyed");
    expect(result.current.status).toBe("running");
  });

  it("destroys the GridApi on unmount (after a microtask)", async () => {
    const adapter = makeAdapter();
    const { result, unmount } = renderHook(() => useGridApi<Row>({ adapter, getRowId }), {
      initialProps: undefined,
    });
    const api = result.current;

    unmount();
    await Promise.resolve();

    expect(api.status).toBe("destroyed");
    const lifecycle = api.refresh({ mode: "reset" });
    expect(lifecycle.ok).toBe(false);
    if (!lifecycle.ok) expect(lifecycle.error.kind).toBe("lifecycle");
  });

  it("selects rows, and applies selectionPolicy at creation and when it changes", () => {
    const adapter = makeAdapter();
    const { result, rerender } = renderHook(
      ({ onQueryChange }: { onQueryChange: "clear" | "follow" | undefined }) =>
        useGridApi<Row>({
          adapter,
          getRowId,
          ...(onQueryChange ? { selectionPolicy: { onQueryChange } } : {}),
        }),
      { initialProps: { onQueryChange: "clear" as "clear" | "follow" | undefined } },
    );
    const api = result.current;
    api.selectRows(["1"]);
    expect(api.isRowSelected("1")).toBe(true);
    expect(api.getSelectionPolicy().onQueryChange).toBe("clear");
    rerender({ onQueryChange: "follow" });
    expect(result.current).toBe(api);
    expect(api.getSelectionPolicy()).toEqual({
      onQueryChange: "follow",
      rangeMode: "toggle-to-target",
      groupToggleFromPartial: "select",
    });
  });
});
