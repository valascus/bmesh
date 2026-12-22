// @vitest-environment happy-dom

import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryAdapter, createGrid, serializeState, type GridApi } from "@bmesh/core";
import { useGridApi } from "./use-grid-api";
import { useUrlState } from "./use-url-state";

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

const renderGridWithUrlState = (opts?: Parameters<typeof useUrlState>[1]) =>
  renderHook(() => {
    const api = useGridApi<Row>({ adapter: makeAdapter(), getRowId });
    useUrlState<Row>(api, opts);
    return api;
  });

// A throwaway grid (outside any hook) used only to obtain a default getState()
// shape for building a seed hash. createGrid is imported at the top of the file.
function createSeedApi(adapter: InMemoryAdapter<Row>): GridApi<Row> {
  return createGrid<Row>({ adapter, getRowId, enabled: false });
}

describe("useUrlState", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    window.location.hash = "";
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("writes a debounced hash entry after a state change", () => {
    const { result } = renderGridWithUrlState();
    act(() => {
      result.current.start();
    });
    act(() => {
      result.current.setSort([{ field: "amount", direction: "desc" }]);
    });
    expect(window.location.hash).toBe("");
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(window.location.hash).toContain("grid=");
  });

  it("writes with the include and exclude of the last render", () => {
    const adapter = makeAdapter();
    const { result, rerender } = renderHook(
      (opts: NonNullable<Parameters<typeof useUrlState>[1]>) => {
        const api = useGridApi<Row>({ adapter, getRowId });
        useUrlState<Row>(api, opts);
        return api;
      },
      { initialProps: {} },
    );
    rerender({ exclude: ["sort"] });
    act(() => {
      result.current.setSort([{ field: "amount", direction: "desc" }]);
    });
    act(() => {
      vi.advanceTimersByTime(300);
    });
    const written = new URLSearchParams(window.location.hash.slice(1)).get("grid") ?? "";
    expect(written).toBe(serializeState(result.current.getState(), { exclude: ["sort"] }));
  });

  it("applies the hash on mount", () => {
    const adapter = makeAdapter();
    const api = createSeedApi(adapter);
    const serialized = serializeState({
      ...api.getState(),
      sort: [{ field: "amount", direction: "desc" }],
    });
    window.location.hash = `#grid=${serialized}`;
    const { result } = renderHook(() => {
      const a = useGridApi<Row>({ adapter: makeAdapter(), getRowId });
      useUrlState<Row>(a);
      return a;
    });
    expect(result.current.getState().sort).toEqual([{ field: "amount", direction: "desc" }]);
  });
});

describe("useUrlState history listeners", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    window.location.hash = "";
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("clears a pending debounced write when a hash-driven apply runs (no stale write)", () => {
    const adapter = makeAdapter();
    const seed = createSeedApi(adapter);
    const serialized = serializeState({
      ...seed.getState(),
      sort: [{ field: "amount", direction: "desc" }],
    });
    const { result } = renderHook(() => {
      const api = useGridApi<Row>({ adapter: makeAdapter(), getRowId });
      useUrlState<Row>(api);
      return api;
    });
    act(() => {
      result.current.start();
    });
    // 1. User edit schedules a debounced write (does NOT advance timers yet).
    act(() => {
      result.current.setSort([{ field: "amount", direction: "asc" }]);
    });
    // 2. A hash-driven apply lands while the debounce is still pending.
    act(() => {
      window.location.hash = `#grid=${serialized}`;
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    expect(result.current.getState().sort).toEqual([{ field: "amount", direction: "desc" }]);
    // 3. Flush any timers: the stale (asc) write must NOT have been scheduled to fire.
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    const hashValue = new URLSearchParams(window.location.hash.replace(/^#/, "")).get("grid");
    expect(hashValue).toBe(serialized);
  });

  it("re-applies state on hashchange and does not write a new entry (no loop)", () => {
    const adapter = makeAdapter();
    const seed = createSeedApi(adapter);
    const serialized = serializeState({
      ...seed.getState(),
      sort: [{ field: "amount", direction: "desc" }],
    });
    const replaceSpy = vi.spyOn(window.history, "replaceState");
    const { result } = renderHook(() => {
      const api = useGridApi<Row>({ adapter: makeAdapter(), getRowId });
      useUrlState<Row>(api);
      return api;
    });
    act(() => {
      result.current.start();
    });
    replaceSpy.mockClear();

    act(() => {
      window.location.hash = `#grid=${serialized}`;
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    act(() => {
      vi.advanceTimersByTime(300);
    });

    expect(result.current.getState().sort).toEqual([{ field: "amount", direction: "desc" }]);
    // the hash-driven apply must not trigger its own debounced replaceState write
    expect(replaceSpy).not.toHaveBeenCalled();
    replaceSpy.mockRestore();
  });
});

describe("useUrlState failure recovery and namespace", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    window.location.hash = "";
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("drops a bad hash and emits exactly one state-url-restore-failed warning", () => {
    window.location.hash = "#grid=not-valid-base64url!!!";
    const warnings: { kind: string }[] = [];
    renderHook(() => {
      const api = useGridApi<Row>({ adapter: makeAdapter(), getRowId });
      api.events.warning.subscribe((event) => warnings.push(event));
      useUrlState<Row>(api);
      return api;
    });
    expect(window.location.hash).not.toContain("grid=");
    expect(warnings.filter((w) => w.kind === "state-url-restore-failed")).toHaveLength(1);
  });

  it("uses a per-grid namespace so two grids do not collide", () => {
    const { result } = renderHook(() => {
      const api = useGridApi<Row>({ adapter: makeAdapter(), getRowId });
      useUrlState<Row>(api, { namespace: "left" });
      return api;
    });
    act(() => {
      result.current.start();
    });
    act(() => {
      result.current.setSort([{ field: "amount", direction: "desc" }]);
    });
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(window.location.hash).toContain("left=");
    expect(window.location.hash).not.toContain("grid=");
  });
});

// Encode an arbitrary persisted payload to a base64url hash value (bypasses serializeState
// so we can craft structurally-valid-but-rejected and version-mismatched payloads).
const encodeHashPayload = (payload: unknown): string => {
  const json = JSON.stringify(payload);
  const bytes = new TextEncoder().encode(json);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
};

describe("useUrlState applyState failure recovery", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    window.location.hash = "";
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("drops the hash and emits exactly one 'apply' warning when applyState rejects", () => {
    // Deserializes fine (valid version + structure) but references an unknown column in
    // columnFilters, which applyState rejects wholesale even under onUnknownRef: "drop".
    const serialized = encodeHashPayload({
      version: 3,
      columns: { order: ["amount"], widths: {}, hidden: [], pinned: {} },
      sort: [],
      columnFilters: { nonexistent: { op: "eq", value: 1 } },
    });
    window.location.hash = `#grid=${serialized}`;
    const warnings: { kind: string; reason?: string }[] = [];
    const { result } = renderHook(() => {
      const api = useGridApi<Row>({ adapter: makeAdapter(), getRowId });
      api.events.warning.subscribe((event) => warnings.push(event));
      useUrlState<Row>(api);
      return api;
    });
    expect(window.location.hash).not.toContain("grid=");
    const restoreWarns = warnings.filter((w) => w.kind === "state-url-restore-failed");
    expect(restoreWarns).toHaveLength(1);
    expect(restoreWarns[0]?.reason).toBe("apply");
    // apply was rejected, so nothing from the patch was committed
    expect(result.current.getState().sort ?? []).toEqual([]);
  });
});

describe("useUrlState restore-failure reasons", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    window.location.hash = "";
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const seedAndRender = (hashValue: string): { warnings: { kind: string; reason?: string }[] } => {
    window.location.hash = `#grid=${hashValue}`;
    const warnings: { kind: string; reason?: string }[] = [];
    renderHook(() => {
      const api = useGridApi<Row>({ adapter: makeAdapter(), getRowId });
      api.events.warning.subscribe((event) => warnings.push(event));
      useUrlState<Row>(api);
      return api;
    });
    return { warnings };
  };

  const expectSingleReason = (
    warnings: { kind: string; reason?: string }[],
    reason: string,
  ): void => {
    expect(window.location.hash).not.toContain("grid=");
    const restoreWarns = warnings.filter((w) => w.kind === "state-url-restore-failed");
    expect(restoreWarns).toHaveLength(1);
    expect(restoreWarns[0]?.reason).toBe(reason);
  };

  it("classifies an oversize payload", () => {
    const oversize = "A".repeat(64 * 1024 + 1);
    const { warnings } = seedAndRender(oversize);
    expectSingleReason(warnings, "oversize");
  });

  it("classifies an unknown-version payload", () => {
    const serialized = encodeHashPayload({
      version: 99,
      columns: { order: [], widths: {}, hidden: [], pinned: {} },
    });
    const { warnings } = seedAndRender(serialized);
    expectSingleReason(warnings, "version");
  });

  it("classifies a valid base64url payload that decodes to non-JSON", () => {
    // Valid base64url, but the decoded bytes are not parseable JSON.
    const { warnings } = seedAndRender("AAAA");
    expectSingleReason(warnings, "parse");
  });

  it("classifies a structurally-valid-but-rejected payload as 'apply'", () => {
    const serialized = encodeHashPayload({
      version: 3,
      columns: { order: ["amount"], widths: {}, hidden: [], pinned: {} },
      sort: [],
      columnFilters: { nonexistent: { op: "eq", value: 1 } },
    });
    const { warnings } = seedAndRender(serialized);
    expectSingleReason(warnings, "apply");
  });
});

describe("useUrlState sensitive filter warning", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    window.location.hash = "";
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const sensitiveAdapter = (): InMemoryAdapter<Row> =>
    new InMemoryAdapter<Row>({
      rows,
      columns: [{ id: "amount", field: "amount", type: "number", sensitive: true }],
      getRowId,
    });

  it("warns once when a sensitive column's filter value is serialized", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { result } = renderHook(() => {
      const api = useGridApi<Row>({ adapter: sensitiveAdapter(), getRowId });
      useUrlState<Row>(api);
      return api;
    });
    act(() => {
      result.current.start();
    });
    act(() => {
      result.current.setFilter({
        kind: "predicate",
        predicate: { field: "amount", op: "gt", value: 5 },
      });
    });
    act(() => {
      vi.advanceTimersByTime(300);
    });
    act(() => {
      result.current.setFilter({
        kind: "predicate",
        predicate: { field: "amount", op: "gt", value: 6 },
      });
    });
    act(() => {
      vi.advanceTimersByTime(300);
    });
    const sensitiveWarns = warnSpy.mock.calls.filter((call) =>
      String(call[0]).includes("sensitive"),
    );
    expect(sensitiveWarns).toHaveLength(1);
    warnSpy.mockRestore();
  });

  it("warns once when a sensitive column-level filter (columnFilters) is serialized", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { result } = renderHook(() => {
      const api = useGridApi<Row>({ adapter: sensitiveAdapter(), getRowId });
      useUrlState<Row>(api);
      return api;
    });
    act(() => {
      result.current.start();
    });
    act(() => {
      // Exercises the Object.keys(state.columnFilters) detection branch (not state.filter).
      result.current.setColumnFilter("amount", { op: "gt", value: 5 });
    });
    act(() => {
      vi.advanceTimersByTime(300);
    });
    const sensitiveWarns = warnSpy.mock.calls.filter((call) =>
      String(call[0]).includes("sensitive"),
    );
    expect(sensitiveWarns).toHaveLength(1);
    warnSpy.mockRestore();
  });

  it("suppresses the sensitive warning in production (NODE_ENV)", () => {
    vi.stubEnv("NODE_ENV", "production");
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { result } = renderHook(() => {
        const api = useGridApi<Row>({ adapter: sensitiveAdapter(), getRowId });
        useUrlState<Row>(api);
        return api;
      });
      act(() => {
        result.current.start();
      });
      act(() => {
        result.current.setFilter({
          kind: "predicate",
          predicate: { field: "amount", op: "gt", value: 5 },
        });
      });
      act(() => {
        vi.advanceTimersByTime(300);
      });
      const sensitiveWarns = warnSpy.mock.calls.filter((call) =>
        String(call[0]).includes("sensitive"),
      );
      expect(sensitiveWarns).toHaveLength(0);
      // a write still happened (the hash carries the serialized state)
      expect(window.location.hash).toContain("grid=");
    } finally {
      warnSpy.mockRestore();
      vi.unstubAllEnvs();
    }
  });
});
