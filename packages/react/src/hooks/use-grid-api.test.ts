// @vitest-environment happy-dom

import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { InMemoryAdapter } from "@bgrid/core";
import { useGridApi } from "./use-grid-api";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

interface Row {
  id: string;
  amount: number;
}

interface RenderHookResult<TResult, TProps> {
  readonly result: { readonly current: TResult };
  rerender(props: TProps): void;
  unmount(): void;
}

const mountedRoots: Root[] = [];

const renderHook = <TResult, TProps>(
  hook: (props: TProps) => TResult,
  options: { initialProps: TProps },
): RenderHookResult<TResult, TProps> => {
  const container = document.createElement("div");
  let current = undefined as TResult;
  let didRender = false;
  let thrown: unknown;

  const HookRunner = ({ props }: { props: TProps }): ReactNode => {
    try {
      current = hook(props);
      didRender = true;
      thrown = undefined;
    } catch (error) {
      thrown = error;
    }
    return null;
  };

  const root = createRoot(container);
  mountedRoots.push(root);

  const render = (props: TProps): void => {
    act(() => {
      root.render(createElement(HookRunner, { props }));
    });
    if (thrown) throw thrown;
  };

  render(options.initialProps);

  return {
    result: {
      get current(): TResult {
        if (!didRender) throw new Error("Hook did not render.");
        return current;
      },
    },
    rerender: render,
    unmount() {
      act(() => {
        root.unmount();
      });
    },
  };
};

const rows: Row[] = Array.from({ length: 10 }, (_, i) => ({ id: String(i), amount: i }));
const getRowId = (row: Row): string => row.id;

const makeAdapter = (): InMemoryAdapter<Row> =>
  new InMemoryAdapter<Row>({
    rows,
    columns: [{ id: "amount", field: "amount", type: "number" }],
    getRowId,
  });

afterEach(() => {
  for (const root of mountedRoots.splice(0)) {
    act(() => {
      root.unmount();
    });
  }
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
