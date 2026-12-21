// @vitest-environment happy-dom

import { act, render } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import type { Adapter, GridApi } from "@bmesh/core";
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

// Phase v2-02 Step 0 placeholders (allowed by PENDING_TODO_IDS in scripts/lint/check-invariants.ts).
describe("P2 fetch determinism (pending)", () => {
  it.todo("T-FD-06 container resize fetches only new blocks");
});

let forceOptionsRender: (() => void) | undefined;

const InlineOptionsParent = ({
  adapter,
  onApi,
}: {
  adapter: Adapter<TestRow>;
  onApi: (api: GridApi<TestRow>) => void;
}) => {
  const [tick, setTick] = useState(0);
  forceOptionsRender = () => setTick((t) => t + 1);
  void tick;
  const api = useGridApi<TestRow>({
    adapter,
    getRowId: testGetRowId,
    // Inline every render: fresh objects with equal values and fresh function members.
    interaction: { rowClick: "open", escape: "clear-range", rowName: (row) => row.id },
    density: { rowHeight: 32, headerHeight: 36 },
    totals: { columns: ["amount"] },
    live: { mode: "manual" },
    look: { banded: true, lines: "horizontal" },
    selectionPolicy: { rangeMode: "ids" } as never,
  });
  onApi(api);
  return <BMesh api={api} aria-label="Items" />;
};

describe("P2 controlled options", () => {
  it("T-FD-13 inline interaction, density, totals, live objects recreated x100 -> 0 fetches, 0 setter calls", async () => {
    const { adapter, stats } = makeCountingAdapter();
    let api: GridApi<TestRow> | undefined;
    render(<InlineOptionsParent adapter={adapter} onApi={(next) => (api = next)} />);
    await act(async () => {
      await settleReal();
    });
    const requestsAfterMount = stats.requests;
    const channel = gridOptionsOf(api!);
    expect(channel.stats.setterCalls).toBe(0);
    for (let i = 0; i < 100; i += 1) {
      act(() => {
        forceOptionsRender?.();
      });
    }
    await act(async () => {
      await settleReal();
    });
    expect(stats.requests).toBe(requestsAfterMount);
    expect(channel.stats.setterCalls).toBe(0);
    // Function members are latest-ref: the newest closure is stored.
    expect(channel.get("interaction")?.rowName?.({ id: "x", amount: 1 } as TestRow)).toBe("x");
  });
});
