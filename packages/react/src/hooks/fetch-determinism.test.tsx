// @vitest-environment happy-dom

import { act, cleanup, render } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { InMemoryAdapter, type Adapter, type GridApi } from "@bmesh/core";
import { BMesh } from "../components/bmesh";
import type { ReactColumnOverlay } from "../types/react-column-overlay";
import { gridOptionsOf } from "./grid-options";
import { useGridApi } from "./use-grid-api";
import { makeCountingAdapter, settleReal, testGetRowId, type TestRow } from "./test-adapters";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

const overlays: ReactColumnOverlay<TestRow>[] = [
  { id: "double", type: "custom", valueGetter: (row: TestRow) => row.amount * 2 },
];

let forceParentRender: (() => void) | undefined;

const Parent = ({
  adapter,
  onApi,
}: {
  adapter: Adapter<TestRow>;
  onApi: (api: GridApi<TestRow>) => void;
}) => {
  const [tick, setTick] = useState(0);
  forceParentRender = () => setTick((t) => t + 1);
  const api = useGridApi<TestRow>({
    adapter,
    getRowId: testGetRowId,
    // Inline every render: a fresh columns array, fresh overlay objects and a fresh renderer.
    columns: [...overlays, { id: "tick", type: "custom", valueGetter: () => tick }],
    rowHeight: 32,
  });
  onApi(api);
  return <BMesh api={api} />;
};

describe("fetch determinism (INV-1, D-3)", () => {
  for (const count of [10, 100]) {
    it(`T-FD-05 parent re-render ×${count} with inline columns/callbacks → 0 extra adapter requests, same api, no throw`, async () => {
      const { adapter, stats } = makeCountingAdapter();
      const apis = new Set<GridApi<TestRow>>();
      render(<Parent adapter={adapter} onApi={(api) => apis.add(api)} />);
      await act(async () => {
        await settleReal();
      });
      const requestsAfterMount = stats.requests;
      expect(requestsAfterMount).toBeGreaterThan(0);

      for (let i = 0; i < count; i += 1) {
        act(() => {
          forceParentRender?.();
        });
      }
      await act(async () => {
        await settleReal();
      });

      expect(stats.requests).toBe(requestsAfterMount);
      expect(apis.size).toBe(1);
      const [api] = [...apis];
      expect(api?.status).toBe("running");
    }, 30_000);
  }

  it("T-FD-08 adapter identity churn → one in-place swap fetch per change, same api", async () => {
    const adapters = Array.from({ length: 5 }, () => makeCountingAdapter());
    let setAdapter: ((adapter: Adapter<TestRow>) => void) | undefined;
    let currentApi: GridApi<TestRow> | undefined;
    const apis = new Set<GridApi<TestRow>>();
    const Host = () => {
      const [adapter, set] = useState<Adapter<TestRow>>(adapters[0]!.adapter);
      setAdapter = set;
      const api = useGridApi<TestRow>({ adapter, getRowId: testGetRowId });
      currentApi = api;
      apis.add(api);
      return null;
    };
    render(<Host />);
    await act(async () => {
      await settleReal();
    });
    expect(adapters[0]!.stats.requests).toBe(1);

    for (const next of adapters.slice(1)) {
      act(() => {
        setAdapter?.(next.adapter);
      });
      await act(async () => {
        await settleReal();
      });
    }

    expect(apis.size).toBe(1);
    expect(currentApi?.status).toBe("running");
    for (const { stats } of adapters) {
      expect(stats.requests).toBe(1); // initial for [0], one adapter-swap fetch for each other
      expect(stats.observers).toBe(0 + (stats === adapters[4]!.stats ? 1 : 0));
    }
    // TODO(P0 diagnostics stream): assert the `adapter-churn` dev warning (> 1 swap/s) once
    // the diagnostics module lands; the swap fetch should carry FetchReason "adapter-swap".
  });
});

describe("P2 fetch determinism: container resize (E-11, R-APP-28)", () => {
  type Observer = { callback: () => void };
  const observers = new Set<Observer>();
  let viewportHeight = 640;
  const originalObserver = globalThis.ResizeObserver;
  const heightDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
  const widthDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");

  const isViewport = (el: Element): boolean => el.classList?.contains("bmesh-viewport") ?? false;
  beforeEach(() => {
    cleanup(); // earlier tests in this file leave their grids mounted
    viewportHeight = 640;
    observers.clear();
    Object.defineProperty(HTMLElement.prototype, "clientHeight", {
      configurable: true,
      get(this: HTMLElement) {
        return isViewport(this) ? viewportHeight : 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, "clientWidth", {
      configurable: true,
      get(this: HTMLElement) {
        return isViewport(this) ? 900 : 0;
      },
    });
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
    if (heightDescriptor)
      Object.defineProperty(HTMLElement.prototype, "clientHeight", heightDescriptor);
    if (widthDescriptor)
      Object.defineProperty(HTMLElement.prototype, "clientWidth", widthDescriptor);
    globalThis.ResizeObserver = originalObserver;
  });

  const resizeTo = async (height: number): Promise<void> => {
    viewportHeight = height;
    await act(async () => {
      for (const observer of [...observers]) observer.callback();
      await settleReal(60);
    });
  };

  it("T-FD-06 container resize fetches only newly exposed blocks", async () => {
    const rows = Array.from({ length: 6_000 }, (_, i) => ({ id: String(i), amount: i }));
    const inner = new InMemoryAdapter<TestRow>({
      rows,
      columns: [{ id: "amount", field: "amount", type: "number" }],
      getRowId: testGetRowId,
    });
    const ranges: { offset: number; limit: number }[] = [];
    const adapter: Adapter<TestRow> = {
      capabilities: inner.capabilities,
      columns: inner.columns,
      getRows(query, ctx) {
        if (query.range.kind === "offset") {
          ranges.push({ offset: query.range.offset, limit: query.range.limit });
        }
        return inner.getRows(query, ctx);
      },
    };
    let api: GridApi<TestRow> | undefined;
    const Host = () => {
      api = useGridApi<TestRow>({ adapter, getRowId: testGetRowId, rowHeight: 32 });
      return <BMesh api={api} aria-label="Items" />;
    };
    const { container } = render(<Host />);
    await act(async () => {
      await settleReal(60);
    });
    const loaded = (): number[] => api!.getSnapshot().rowIdByIndex.map(Number);
    expect(ranges.length).toBeGreaterThan(0);

    // Scroll near the end of the first loaded block so that growing the container exposes rows
    // past it, then let the window settle.
    const viewport = container.querySelector<HTMLElement>(".bmesh-viewport")!;
    await act(async () => {
      viewport.scrollTop = 32 * 470;
      viewport.dispatchEvent(new Event("scroll"));
      await settleReal(60);
    });
    const known = ranges.map((range) => [range.offset, range.offset + range.limit] as const);
    ranges.length = 0;

    // Grow: 640 -> 3_200 px (20 -> 100 rows). Only rows beyond what is already cached are asked
    // for, and no request restarts from a block that is already resident.
    await resizeTo(3_200);
    const resident = (index: number): boolean => known.some(([a, b]) => index >= a && index < b);
    for (const range of ranges) {
      const overlapsResident = known.some(
        ([a, b]) => range.offset >= a && range.offset < b && range.offset + range.limit <= b,
      );
      expect(overlapsResident, `request ${JSON.stringify(range)} is fully resident`).toBe(false);
    }
    // The grow did expose uncached rows (the test is not vacuous), and one request covers them.
    expect(ranges).toHaveLength(1);
    expect(ranges[0]!.offset).toBeGreaterThanOrEqual(540);
    expect(loaded().length).toBeGreaterThan(0);
    expect(resident(470)).toBe(true);
    for (const range of ranges) known.push([range.offset, range.offset + range.limit]);

    // Shrink and re-grow to a size already covered: nothing is fetched.
    ranges.length = 0;
    await resizeTo(640);
    await resizeTo(3_200);
    await resizeTo(1_280);
    expect(ranges).toEqual([]);
    expect(api!.getSnapshot().queryState.kind).toBe("success");
  });
});
