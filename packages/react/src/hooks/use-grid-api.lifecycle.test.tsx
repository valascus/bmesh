// @vitest-environment happy-dom

import { Sel } from "@bmesh/core";
import { act, cleanup, render, renderHook } from "@testing-library/react";
import { Activity, StrictMode, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRequestScheduler, densityOf, type Adapter, type GridApi } from "@bmesh/core";
import { BMesh } from "../components/bmesh";
import { gridOptionsOf } from "./grid-options";
import { stubViewportSize, type ViewportStub } from "./test-viewport";
import { useGridApi } from "./use-grid-api";
import { makeCountingAdapter, settleReal, testGetRowId, type TestRow } from "./test-adapters";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("useGridApi lifecycle (INV-2, INV-13)", () => {
  it("T-LC-01 api is stable per gridKey (re-render ×100 with inline adapter-free props)", async () => {
    const { adapter, stats } = makeCountingAdapter();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { result, rerender } = renderHook(
      ({ n }: { n: number }) =>
        useGridApi<TestRow>({
          adapter,
          getRowId: testGetRowId,
          gridKey: "orders",
          // Inline on every render: columns, initial state.
          columns: [
            { id: "double", type: "custom", valueGetter: (row: TestRow) => row.amount * n },
          ],
          initialState: {
            version: 3,
            columns: { order: [], widths: {}, hidden: [], pinned: {} },
            sort: [],
            expandedGroups: [],
            expandedDetail: [],
            selection: Sel.serialize(Sel.empty({}, [])),
          },
        }),
      { initialProps: { n: 0 } },
    );
    const first = result.current;
    await act(async () => {
      await settleReal();
    });
    const requestsAfterMount = stats.requests;

    for (let n = 1; n <= 100; n += 1) rerender({ n });
    await act(async () => {
      await settleReal();
    });

    expect(result.current).toBe(first);
    expect(first.status).toBe("running");
    expect(stats.requests).toBe(requestsAfterMount);
  });

  it("T-LC-02 a destroyed api returns the lifecycle error after unmount and never throws", async () => {
    const { adapter } = makeCountingAdapter();
    const { result, unmount } = renderHook(() =>
      useGridApi<TestRow>({ adapter, getRowId: testGetRowId }),
    );
    const api = result.current;
    unmount();
    await Promise.resolve();
    expect(api.status).toBe("destroyed");
    for (const call of [
      () => api.refresh({ mode: "reset" }),
      () => api.setSort([]),
      () => api.setColumnWidth("amount", 10),
      () => api.start(),
      () => api.setAdapter(makeCountingAdapter().adapter),
    ]) {
      const outcome = call();
      expect(outcome.ok).toBe(false);
      if (!outcome.ok) expect(outcome.error.kind).toBe("lifecycle");
    }
  });

  it("T-LC-03 <StrictMode> mount issues exactly one adapter request and never starts a destroyed api", async () => {
    const { adapter, stats } = makeCountingAdapter();
    const apis: GridApi<TestRow>[] = [];
    const Probe = (): ReactNode => {
      const api = useGridApi<TestRow>({ adapter, getRowId: testGetRowId });
      apis.push(api);
      return null;
    };
    render(
      <StrictMode>
        <Probe />
      </StrictMode>,
    );
    await act(async () => {
      await settleReal();
    });

    expect(stats.requests).toBe(1);
    // StrictMode double-renders on mount; the committed api is the last one rendered.
    const committed = apis[apis.length - 1]!;
    // Regression (old use-grid-api.ts:54-60): the StrictMode cleanup destroyed the api and the
    // re-mount then started the destroyed api.
    expect(committed.status).toBe("running");
    expect(committed.getSnapshot().queryState.kind).toBe("success");
    expect(stats.observers).toBe(1);
  });

  it("T-LC-04 a getRowId change after start is ignored with a dev warning", async () => {
    const { adapter, stats } = makeCountingAdapter();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const original = (row: TestRow): string => row.id;
    const changed = (row: TestRow): string => `x-${row.id}`;
    const { result, rerender } = renderHook(
      ({ getRowId }) => useGridApi<TestRow>({ adapter, getRowId }),
      { initialProps: { getRowId: original } },
    );
    const first = result.current;
    await act(async () => {
      await settleReal();
    });
    const requests = stats.requests;

    rerender({ getRowId: changed });
    rerender({ getRowId: (row: TestRow) => `y-${row.id}` });
    await act(async () => {
      await settleReal();
    });

    expect(result.current).toBe(first);
    expect(first.getRowId({ id: "7", amount: 7 })).toBe("7");
    expect(stats.requests).toBe(requests);
    const messages = warn.mock.calls.map((call) => String(call[0]));
    expect(messages.filter((m) => m.includes("getRowId-changed"))).toHaveLength(1);
  });

  it("T-LC-05 destroy aborts in-flight requests; 0 listeners and timers remain", async () => {
    vi.useFakeTimers({
      toFake: [
        "setTimeout",
        "clearTimeout",
        "setInterval",
        "clearInterval",
        "requestAnimationFrame",
        "cancelAnimationFrame",
      ],
    });
    const { adapter, stats } = makeCountingAdapter({ hang: true });
    const { result, unmount } = renderHook(() =>
      useGridApi<TestRow>({ adapter, getRowId: testGetRowId, filterDebounceMs: 150 }),
    );
    act(() => {
      vi.advanceTimersByTime(20); // run the start frame → initial request (hangs)
    });
    expect(stats.requests).toBe(1);
    expect(stats.observers).toBe(1);
    const api = result.current;
    act(() => {
      api.setSort([{ field: "amount", direction: "desc" }]);
      api.setFilter({ kind: "predicate", predicate: { field: "amount", op: "gt", value: 3 } });
    });
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    unmount();
    await Promise.resolve();

    expect(api.status).toBe("destroyed");
    expect(stats.aborted).toBeGreaterThanOrEqual(1);
    expect(stats.observers).toBe(0);
    expect(stats.unsubscribes).toBe(stats.subscribes);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("T-LC-11 <Activity> hidden → visible keeps a running grid (fresh api after a hide)", async () => {
    const { adapter, stats } = makeCountingAdapter();
    const apis: GridApi<TestRow>[] = [];
    const Probe = (): ReactNode => {
      const api = useGridApi<TestRow>({ adapter, getRowId: testGetRowId, gridKey: "orders" });
      apis.push(api);
      return null;
    };
    const App = ({ mode }: { mode: "hidden" | "visible" }): ReactNode => (
      <StrictMode>
        <Activity mode={mode}>
          <Probe />
        </Activity>
      </StrictMode>
    );
    const settle = async (): Promise<void> => {
      await act(async () => {
        await settleReal();
      });
    };

    // Rendered hidden first: no effects, no request.
    const { rerender } = render(<App mode="hidden" />);
    await settle();
    expect(stats.requests).toBe(0);

    // Shown: effects mount → one initial request.
    rerender(<App mode="visible" />);
    await settle();
    const shown = apis[apis.length - 1]!;
    expect(shown.status).toBe("running");
    expect(stats.requests).toBe(1);

    // Hidden again: layout cleanups run while hook state survives; the deferred destroy fires.
    rerender(<App mode="hidden" />);
    await settle();
    expect(shown.status).toBe("destroyed");
    expect(stats.observers).toBe(0);

    // Visible again: the hook rebuilds the api for the same gridKey instead of returning a dead one.
    expect(() => rerender(<App mode="visible" />)).not.toThrow();
    await settle();
    const reshown = apis[apis.length - 1]!;
    expect(reshown).not.toBe(shown);
    expect(reshown.status).toBe("running");
    expect(reshown.getSnapshot().queryState.kind).toBe("success");
    expect(stats.requests).toBe(2);
    expect(stats.observers).toBe(1);
    const restarted = reshown.start();
    expect(restarted.ok).toBe(true);
  });

  it("enabled maps to start/stop without recreating the api", async () => {
    const { adapter, stats } = makeCountingAdapter();
    const { result, rerender } = renderHook(
      ({ enabled }) => useGridApi<TestRow>({ adapter, getRowId: testGetRowId, enabled }),
      { initialProps: { enabled: false } },
    );
    const first = result.current;
    await act(async () => {
      await settleReal();
    });
    expect(first.status).toBe("created");
    expect(stats.requests).toBe(0);

    rerender({ enabled: true });
    await act(async () => {
      await settleReal();
    });
    expect(result.current).toBe(first);
    expect(first.status).toBe("running");
    expect(stats.requests).toBe(1);

    rerender({ enabled: false });
    await act(async () => {
      await settleReal();
    });
    expect(result.current).toBe(first);
    expect(first.status).toBe("stopped");
    expect(stats.observers).toBe(0);
  });
});

describe("useGridApi option classes (§7.6)", () => {
  it("T-LC-10 setters on a created and on a stopped api succeed with 0 requests", async () => {
    const { adapter, stats } = makeCountingAdapter();
    const { result, rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) =>
        useGridApi<TestRow>({
          adapter,
          getRowId: testGetRowId,
          enabled,
          density: { rowHeight: 28 },
        }),
      { initialProps: { enabled: false } },
    );
    const api = result.current;
    const density = densityOf(api);
    const runSetters = (amount: number) => {
      expect(api.setSort([{ field: "amount", direction: "desc" }]).ok).toBe(true);
      expect(
        api.setFilter({
          kind: "predicate",
          predicate: { field: "amount", op: "gt", value: amount },
        } as never).ok,
      ).toBe(true);
      expect(api.setColumnWidth("amount", 120 + amount).ok).toBe(true);
      expect(density.setLook({ banded: amount % 2 === 0 }).ok).toBe(true);
      // Controlled-option precedence: the prop is the only writer.
      const rejected = density.setDensity({ rowHeight: 40 });
      expect(rejected.ok).toBe(false);
      expect(!rejected.ok && rejected.error.kind).toBe("validation");
      expect(!rejected.ok && rejected.error.code).toBe("controlled-option");
    };
    expect(api.status).toBe("created");
    runSetters(1);
    await act(async () => {
      await settleReal();
    });
    expect(stats.requests).toBe(0);

    rerender({ enabled: true });
    await act(async () => {
      await settleReal();
    });
    expect(api.status).toBe("running");
    expect(stats.requests).toBe(1); // one fetch for the accumulated state

    rerender({ enabled: false });
    expect(api.status).toBe("stopped");
    runSetters(2);
    await act(async () => {
      await settleReal();
    });
    expect(stats.requests).toBe(1);
    expect(density.getDensity().rowHeight).toBe(28);
  });

  it("an uncontrolled option accepts the setter; a read-once change warns once", async () => {
    const { adapter } = makeCountingAdapter();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { result, rerender } = renderHook(
      ({ cache }: { cache: number }) =>
        useGridApi<TestRow>({
          adapter,
          getRowId: testGetRowId,
          enabled: false,
          blockCache: { blockSize: cache } as never,
        }),
      { initialProps: { cache: 100 } },
    );
    const channel = gridOptionsOf(result.current);
    const density = densityOf(result.current);
    expect(density.setDensity({ rowHeight: 40 }).ok).toBe(true);
    expect(density.getDensity().rowHeight).toBe(40);
    rerender({ cache: 100 });
    expect(warn).not.toHaveBeenCalled();
    rerender({ cache: 200 });
    rerender({ cache: 300 });
    expect(
      warn.mock.calls.filter(([m]) => String(m).includes("option-ignored:blockCache")),
    ).toHaveLength(1);
    expect(channel.get("blockCache")).toEqual({ blockSize: 100 });
  });
});

describe("T-LC-13 a portal container that comes with a second render", () => {
  const warningsOf = (...containers: (HTMLElement | null)[]): number => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { adapter } = makeCountingAdapter();
    const { rerender } = renderHook(
      ({ portalContainer }: { portalContainer: HTMLElement | null }) =>
        useGridApi<TestRow>({ adapter, getRowId: testGetRowId, portalContainer }),
      { initialProps: { portalContainer: containers[0] as HTMLElement | null } },
    );
    for (const portalContainer of containers.slice(1)) rerender({ portalContainer });
    return warn.mock.calls.filter(([m]) => String(m).includes("portal-container-late")).length;
  };

  it("is told in development, once", () => {
    const element = document.createElement("div");
    expect(warningsOf(null, element, null, element)).toBe(1);
  });

  it("is not told of one that was there from the start, or never comes", () => {
    const element = document.createElement("div");
    expect(warningsOf(element, element, document.createElement("div"))).toBe(0);
    expect(warningsOf(null, null)).toBe(0);
  });
});

describe("T-LC-12 requestScheduler and blockCache reach the core", () => {
  it("two grids on one scheduler have no more requests at once than it allows", async () => {
    const requestScheduler = createRequestScheduler({ maxConcurrent: 1 });
    let running = 0;
    let most = 0;
    const limits: number[] = [];
    const slow = (): Adapter<TestRow> => {
      const { adapter } = makeCountingAdapter();
      return {
        capabilities: adapter.capabilities,
        columns: adapter.columns,
        getRows: async (request, ctx) => {
          limits.push(request.range.limit);
          most = Math.max(most, (running += 1));
          await settleReal();
          running -= 1;
          return adapter.getRows(request, ctx);
        },
      };
    };
    const [left, right] = [slow(), slow()];
    const { unmount } = renderHook(() => {
      const shared = {
        getRowId: testGetRowId,
        requestScheduler,
        blockCache: { blockSize: 7 },
        prefetchRows: 0,
        initialViewport: { containerHeight: 100 },
      };
      useGridApi<TestRow>({ adapter: left, ...shared });
      useGridApi<TestRow>({ adapter: right, ...shared });
    });
    await act(async () => {
      for (let i = 0; i < 8; i += 1) await settleReal();
    });
    expect(limits.length).toBeGreaterThanOrEqual(2);
    expect(most).toBe(1);
    expect(limits.every((limit) => limit % 7 === 0)).toBe(true);
    unmount();
  });
});

describe("T-LC-08 deferUntilSized (E-5, R-APP-34)", () => {
  type Observer = { callback: () => void };
  const observers = new Set<Observer>();
  const originalObserver = globalThis.ResizeObserver;
  let stub: ViewportStub;

  beforeEach(() => {
    cleanup();
    observers.clear();
    // Zero-size box: what a grid inside a closed dialog or a hidden tab measures.
    stub = stubViewportSize(0, 0);
    globalThis.ResizeObserver = class {
      readonly #entry: Observer;
      constructor(callback: () => void) {
        this.#entry = { callback };
      }
      observe(): void {
        observers.add(this.#entry);
      }
      unobserve(): void {}
      disconnect(): void {
        observers.delete(this.#entry);
      }
    } as unknown as typeof ResizeObserver;
  });
  afterEach(() => {
    cleanup();
    stub.restore();
    globalThis.ResizeObserver = originalObserver;
  });

  const resize = async (height: number, width: number): Promise<void> => {
    stub.size.height = height;
    stub.size.width = width;
    await act(async () => {
      for (const observer of observers) observer.callback();
      await settleReal();
    });
  };

  const Host = ({
    adapter,
    onApi,
    defer,
  }: {
    adapter: ReturnType<typeof makeCountingAdapter>["adapter"];
    onApi: (api: GridApi<TestRow>) => void;
    defer?: boolean;
  }) => {
    const api = useGridApi<TestRow>({
      adapter,
      getRowId: testGetRowId,
      ...(defer === undefined ? {} : { deferUntilSized: defer }),
    });
    onApi(api);
    return <BMesh api={api} aria-label="Items" />;
  };

  it("defers `initial` until the viewport has a non-zero size, then fetches exactly once", async () => {
    const { adapter, stats } = makeCountingAdapter();
    let api: GridApi<TestRow> | undefined;
    render(<Host adapter={adapter} onApi={(next) => (api = next)} />);
    await act(async () => {
      await settleReal();
    });
    expect(stats.requests).toBe(0);
    expect(api?.status).toBe("created");
    expect(stats.subscribes).toBe(0); // the live subscription attaches with the start

    // Still a 0 x 0 box: not sized.
    await resize(0, 0);
    expect(stats.requests).toBe(0);
    expect(api?.status).toBe("created");

    await resize(300, 800);
    expect(stats.requests).toBe(1);
    expect(api?.status).toBe("running");
    expect(document.querySelectorAll("[data-bmesh-row-id]").length).toBeGreaterThan(0);

    // Later size changes (including back to zero and up again) never issue another `initial`.
    await resize(0, 0);
    await resize(600, 800);
    expect(stats.requests).toBe(1);
  });

  it("an auto-height grid (a width, no height yet) is sized and starts", async () => {
    const { adapter, stats } = makeCountingAdapter();
    render(<Host adapter={adapter} onApi={() => undefined} />);
    await act(async () => {
      await settleReal();
    });
    expect(stats.requests).toBe(0);
    await resize(0, 800);
    expect(stats.requests).toBe(1);
  });

  it("deferUntilSized: false starts at once, even at zero size", async () => {
    const { adapter, stats } = makeCountingAdapter();
    let api: GridApi<TestRow> | undefined;
    render(<Host adapter={adapter} onApi={(next) => (api = next)} defer={false} />);
    await act(async () => {
      await settleReal();
    });
    expect(stats.requests).toBe(1);
    expect(api?.status).toBe("running");
  });

  it("a headless api (no Body to measure) is never held back", async () => {
    const { adapter, stats } = makeCountingAdapter();
    const { result } = renderHook(() => useGridApi<TestRow>({ adapter, getRowId: testGetRowId }));
    await act(async () => {
      await settleReal();
    });
    expect(stats.requests).toBe(1);
    expect(result.current.status).toBe("running");
  });

  it("StrictMode mount at zero size, then a size: exactly one request", async () => {
    const { adapter, stats } = makeCountingAdapter();
    render(
      <StrictMode>
        <Host adapter={adapter} onApi={() => undefined} />
      </StrictMode>,
    );
    await act(async () => {
      await settleReal();
    });
    expect(stats.requests).toBe(0);
    await resize(400, 800);
    expect(stats.requests).toBe(1);
  });

  it("unmounting while waiting for a size never starts the grid and leaks nothing", async () => {
    const { adapter, stats } = makeCountingAdapter();
    let api: GridApi<TestRow> | undefined;
    const view = render(<Host adapter={adapter} onApi={(next) => (api = next)} />);
    await act(async () => {
      await settleReal();
    });
    view.unmount();
    await act(async () => {
      await settleReal();
    });
    expect(observers.size).toBe(0);
    expect(stats.requests).toBe(0);
    expect(stats.observers).toBe(0);
    expect(api?.status).toBe("destroyed");
  });
});

describe("useGridApi selection", () => {
  it("T-SL-68 taking the selectionPolicy option away restores the default policy", () => {
    const { adapter } = makeCountingAdapter();
    const { result, rerender } = renderHook(
      ({ follow }: { follow: boolean }) =>
        useGridApi<TestRow>({
          adapter,
          getRowId: testGetRowId,
          ...(follow ? { selectionPolicy: { onQueryChange: "follow" as const } } : {}),
        }),
      { initialProps: { follow: true } },
    );
    expect(result.current.getSelectionPolicy().onQueryChange).toBe("follow");
    rerender({ follow: false });
    expect(result.current.getSelectionPolicy().onQueryChange).toBe("narrow");
  });

  it("T-SL-68 a policy set through the api stays when there never was an option", () => {
    const { adapter } = makeCountingAdapter();
    const { result, rerender } = renderHook(() =>
      useGridApi<TestRow>({ adapter, getRowId: testGetRowId }),
    );
    result.current.setSelectionPolicy({ onQueryChange: "clear" });
    rerender();
    expect(result.current.getSelectionPolicy().onQueryChange).toBe("clear");
  });

  it("T-SL-69 `selection: undefined` does not turn selection off", () => {
    const { adapter } = makeCountingAdapter();
    const { result } = renderHook(() =>
      useGridApi<TestRow>({ adapter, getRowId: testGetRowId, selection: undefined as never }),
    );
    expect(result.current.selectAllMatching().ok).toBe(true);
  });
});
