// @vitest-environment happy-dom

import { act, createElement, useRef, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { InMemoryAdapter } from "@bgrid/core";
import { useCellValue } from "./use-cell-value";
import { useGridApi } from "./use-grid-api";
import { BGridProvider } from "./use-grid-api-context";
import { useGridSnapshot } from "./use-grid-snapshot";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

interface Row {
  id: string;
  amount: number;
  label: string;
}

interface RenderHookResult<TResult> {
  readonly result: { readonly current: TResult };
  unmount(): void;
}

const mountedRoots: Root[] = [];

const getRowId = (row: Row): string => row.id;

const waitFor = async (assertion: () => void): Promise<void> => {
  let lastError: unknown;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      assertion();
      return;
    } catch (error) {
      lastError = error;
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
    }
  }
  throw lastError;
};

const renderHook = <TResult>(
  hook: () => TResult,
  options: { wrapper?: ({ children }: { children: ReactNode }) => ReactNode } = {},
): RenderHookResult<TResult> => {
  const container = document.createElement("div");
  let current = undefined as TResult;
  let didRender = false;
  let thrown: unknown;

  const HookRunner = (): ReactNode => {
    try {
      current = hook();
      didRender = true;
      thrown = undefined;
    } catch (error) {
      thrown = error;
    }
    return null;
  };

  const tree = options.wrapper
    ? createElement(options.wrapper, null, createElement(HookRunner))
    : createElement(HookRunner);

  const root = createRoot(container);
  mountedRoots.push(root);

  act(() => {
    root.render(tree);
  });
  if (thrown) throw thrown;

  return {
    result: {
      get current(): TResult {
        if (!didRender) throw new Error("Hook did not render.");
        return current;
      },
    },
    unmount() {
      act(() => {
        root.unmount();
      });
    },
  };
};

const makeAdapter = (): InMemoryAdapter<Row> =>
  new InMemoryAdapter<Row>({
    rows: [
      { id: "r1", amount: 10, label: "first" },
      { id: "r2", amount: 20, label: "second" },
    ],
    columns: [
      { id: "amount", field: "amount", type: "number" },
      { id: "label", field: "label", type: "string" },
    ],
    getRowId,
  });

const makeWrapper = (adapter: InMemoryAdapter<Row>) => {
  const Wrapper = ({ children }: { children: ReactNode }): ReactNode => {
    const api = useGridApi<Row>({ adapter, getRowId });
    useGridSnapshot(api);
    return createElement(BGridProvider, { value: { api, customRenderers: {} } as never }, children);
  };
  return Wrapper;
};

afterEach(() => {
  for (const root of mountedRoots.splice(0)) {
    act(() => {
      root.unmount();
    });
  }
});

describe("useCellValue", () => {
  it("returns the current cell value and re-renders when that cell changes", async () => {
    const adapter = makeAdapter();
    const { result } = renderHook(() => useCellValue("r1", "amount"), {
      wrapper: makeWrapper(adapter),
    });

    await waitFor(() => {
      expect(result.current).toBe(10);
    });

    act(() => {
      adapter.setData([
        { id: "r1", amount: 999, label: "first" },
        { id: "r2", amount: 20, label: "second" },
      ]);
    });

    await waitFor(() => {
      expect(result.current).toBe(999);
    });
  });

  it("does not re-render when another cell changes", async () => {
    const adapter = makeAdapter();
    const renderCount = { current: 0 };
    const { result } = renderHook(
      () => {
        const count = useRef(0);
        count.current += 1;
        renderCount.current = count.current;
        return useCellValue("r1", "amount");
      },
      {
        wrapper: makeWrapper(adapter),
      },
    );

    await waitFor(() => {
      expect(result.current).toBe(10);
    });
    const rendersAfterInitialLoad = renderCount.current;

    act(() => {
      adapter.setData([
        { id: "r1", amount: 10, label: "changed" },
        { id: "r2", amount: 20, label: "second" },
      ]);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });

    expect(result.current).toBe(10);
    expect(renderCount.current).toBe(rendersAfterInitialLoad);
  });

  it("throws a clear error when called outside a BGrid subtree", () => {
    expect(() => renderHook(() => useCellValue("r1", "amount"))).toThrow(/context is missing/);
  });
});
