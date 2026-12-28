// @vitest-environment happy-dom

import { act, renderHook } from "@testing-library/react";
import { StrictMode } from "react";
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

const written = (state: Partial<ReturnType<GridApi<Row>["getState"]>>): string =>
  serializeState({ ...createSeedApi(makeAdapter()).getState(), ...state });

/** What Back and Forward do: another URL, then the events. */
const travel = (hash: string): void =>
  act(() => {
    window.history.replaceState(window.history.state, "", hash === "" ? "/" : hash);
    window.dispatchEvent(new PopStateEvent("popstate"));
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });

describe("useUrlState says the whole of what it writes", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    window.history.replaceState(null, "", "/");
  });
  afterEach(() => {
    vi.useRealTimers();
    window.history.replaceState(null, "", "/");
  });
  const byAmount = [{ field: "amount", direction: "desc" }] as const;
  const over5 = { kind: "predicate", predicate: { field: "amount", op: "gt", value: 5 } } as const;
  const mount = (
    opts?: Parameters<typeof useUrlState>[1],
    initialState?: Parameters<typeof useGridApi<Row>>[0]["initialState"],
  ) => {
    const adapter = makeAdapter();
    const view = renderHook(() => {
      const api = useGridApi<Row>({
        adapter,
        getRowId,
        ...(initialState ? { initialState } : {}),
      });
      useUrlState<Row>(api, opts);
      return api;
    });
    return view.result.current;
  };
  const settle = (): void => act(() => void vi.advanceTimersByTime(300));

  it("Back empties a filter, a column filter and a grouping that the older entry does not have", () => {
    const api = mount();
    travel(`#grid=${written({ sort: byAmount })}`);
    act(() => {
      api.setFilter(over5);
      api.setColumnFilter("amount", { op: "gt", value: 1 });
      api.setGroupBy([{ field: "amount" }]);
    });
    settle();
    travel(`#grid=${written({ sort: byAmount })}`);
    const state = api.getState();
    expect(state.sort).toEqual(byAmount);
    expect(state.filter).toBeUndefined();
    expect(state.columnFilters ?? {}).toEqual({});
    expect(state.groupBy ?? []).toEqual([]);
  });

  it("Back to a URL without the entry gives what the grid started with", () => {
    const start = { ...createSeedApi(makeAdapter()).getState(), sort: byAmount };
    const api = mount(undefined, start);
    act(() => {
      api.setSort([]);
      api.setFilter(over5);
    });
    settle();
    travel("");
    expect(api.getState().sort).toEqual(byAmount);
    expect(api.getState().filter).toBeUndefined();
    // The same change again is a change again.
    act(() => void api.setFilter(over5));
    settle();
    expect(window.location.hash).toContain("grid=");
  });

  it("INV-19 a link and Back bring the open groups of a grouping", () => {
    const grouped = {
      groupBy: [{ field: "amount" as const }],
      expandedGroups: ["group:amount:number:3"],
    };
    window.history.replaceState(null, "", `#grid=${written(grouped)}`);
    const api = mount();
    expect(api.getState()).toMatchObject(grouped);
    act(() => void api.setGroupBy([]));
    settle();
    expect(api.getState().expandedGroups).toEqual([]);
    travel(`#grid=${written(grouped)}`);
    expect(api.getState()).toMatchObject(grouped);
  });

  it("leaves alone what it does not write", () => {
    const api = mount({ exclude: ["sort"] });
    act(() => {
      api.setSort(byAmount);
      api.setFilter(over5);
    });
    settle();
    travel("");
    expect(api.getState().sort).toEqual(byAmount);
    expect(api.getState().filter).toBeUndefined();
  });

  it("writes no entry of its own after Back, so that Forward stays", () => {
    const api = mount({ history: "push" });
    act(() => void api.setSort(byAmount));
    settle();
    const push = vi.spyOn(window.history, "pushState");
    travel("");
    act(() => void api.refresh());
    settle();
    expect(push).not.toHaveBeenCalled();
    push.mockRestore();
  });

  it("keeps a change that is not written yet when another part of the URL changes", () => {
    const api = mount();
    act(() => void api.setSort(byAmount));
    travel("#other=1");
    settle();
    expect(api.getState().sort).toEqual(byAmount);
    expect(window.location.hash).toMatch(/^#other=1&grid=/);
  });

  describe("beside a router", () => {
    /** The page of the grid with a filter in the URL, and the queries that the server got since. */
    const onPage = async (url: string) => {
      vi.useRealTimers();
      window.history.replaceState(null, "", url);
      const adapter = makeAdapter();
      const getRows = vi.spyOn(adapter, "getRows");
      const { result, unmount } = renderHook(() => {
        const api = useGridApi<Row>({ adapter, getRowId });
        useUrlState<Row>(api, { debounceMs: 0 });
        return api;
      });
      const wait = () => act(() => new Promise<void>((resolve) => void setTimeout(resolve, 20)));
      const api = result.current;
      act(() => {
        api.start();
        api.setFilter(over5);
      });
      await wait();
      expect(window.location.hash).toContain("grid=");
      getRows.mockClear();
      return { api, getRows, unmount, wait };
    };

    it("INV-1 reads nothing for a page of a hash router that the user leaves", async () => {
      const { getRows, unmount, wait } = await onPage("/#/items");
      // The router keeps the page until the loader of the next one is done, as most do.
      const route = () => void setTimeout(unmount, 10);
      window.addEventListener("hashchange", route);
      act(() => {
        window.history.pushState(null, "", "#/customers");
        window.dispatchEvent(new HashChangeEvent("hashchange"));
      });
      await wait();
      window.removeEventListener("hashchange", route);
      expect(getRows).not.toHaveBeenCalled();
    });

    it("INV-1 reads nothing when Back leaves the page of the grid", async () => {
      const { getRows, unmount, wait } = await onPage("/items");
      const route = () => void setTimeout(unmount, 10);
      window.addEventListener("popstate", route);
      act(() => {
        window.history.replaceState(null, "", "/customers");
        window.dispatchEvent(new PopStateEvent("popstate"));
      });
      await wait();
      window.removeEventListener("popstate", route);
      expect(getRows).not.toHaveBeenCalled();
    });

    it("does not write a change into the page that the user went to meanwhile", async () => {
      const { api, wait } = await onPage("/#/items");
      act(() => {
        api.setSort(byAmount);
        window.history.pushState(null, "", "#/customers");
        window.dispatchEvent(new HashChangeEvent("hashchange"));
      });
      await wait();
      expect(window.location.hash).toBe("#/customers");
    });

    it("comes back to the page of the grid without the entry: the start again", async () => {
      const { api, wait } = await onPage("/#/items");
      const go = (hash: string) =>
        act(() => {
          window.history.pushState(null, "", hash);
          window.dispatchEvent(new HashChangeEvent("hashchange"));
        });
      go("#/items/5");
      // What is changed there is written there: the list is on this page too.
      act(() => void api.setSort(byAmount));
      await wait();
      expect(window.location.hash).toMatch(/^#\/items\/5\?grid=/);
      go("#/items");
      await wait();
      expect(api.getState().filter).toBeUndefined();
    });

    it("keeps the filter of a list that stays while the router opens an item beside it", async () => {
      const { api, wait } = await onPage("/#/items");
      act(() => {
        window.history.pushState(null, "", "#/items/5");
        window.dispatchEvent(new HashChangeEvent("hashchange"));
      });
      await wait();
      expect(api.getState().filter).toEqual(over5);
    });
  });

  it("two grids on a page: Back of one leaves the other and what it still has to write", () => {
    const [left, right] = [mount({ namespace: "left" }), mount({ namespace: "right" })];
    act(() => {
      left.setSort(byAmount);
      right.setSort(byAmount);
    });
    settle();
    const both = window.location.hash;
    act(() => void left.setFilter(over5));
    settle();
    act(() => void right.setFilter(over5));
    travel(both);
    expect(left.getState().filter).toBeUndefined();
    expect(right.getState().filter).toEqual(over5);
    settle();
    expect(new URLSearchParams(window.location.hash.slice(1)).get("right")).toBe(
      written({ ...right.getState() }),
    );
  });

  it("StrictMode applies the entry once, and Back to no entry still gives the start", () => {
    window.history.replaceState(null, "", `#grid=${written({ filter: over5 })}`);
    const adapter = makeAdapter();
    const { result } = renderHook(
      () => {
        const api = useGridApi<Row>({ adapter, getRowId });
        useUrlState<Row>(api);
        return api;
      },
      { wrapper: StrictMode },
    );
    expect(result.current.getState().filter).toEqual(over5);
    travel("");
    expect(result.current.getState().filter).toBeUndefined();
  });

  it("applies the entry to a grid that is built again", () => {
    window.history.replaceState(null, "", `#grid=${written({ sort: byAmount })}`);
    const adapter = makeAdapter();
    const { result, rerender } = renderHook(
      ({ gridKey }) => {
        const api = useGridApi<Row>({ adapter, getRowId, gridKey });
        useUrlState<Row>(api);
        return api;
      },
      { initialProps: { gridKey: "a" } },
    );
    const first = result.current;
    rerender({ gridKey: "b" });
    expect(result.current).not.toBe(first);
    expect(result.current.getState().sort).toEqual(byAmount);
  });

  it.each(["replace", "push"] as const)("keeps history.state with %s", (history) => {
    const router = { key: "abc", idx: 3 };
    window.history.replaceState(router, "", "/");
    const api = mount({ history });
    act(() => void api.setSort(byAmount));
    settle();
    expect(window.location.hash).toContain("grid=");
    expect(window.history.state).toEqual(router);
    travel("#grid=broken!!!");
    expect(window.location.hash).toBe("");
    expect(window.history.state).toEqual(router);
  });

  it.each([
    ["#/items", "#/items?grid=X", "#/items"],
    ["#/items?tab=a%20b&x", "#/items?tab=a%20b&x&grid=X", "#/items?tab=a%20b&x"],
    ["#!/items#part", "#!/items?grid=X#part", "#!/items#part"],
    ["#part-2", "#part-2&grid=X", "#part-2"],
    ["#a=1+2&grid=old&b=%2F", "#a=1+2&grid=X&b=%2F", "#a=1+2&b=%2F"],
  ])("keeps the rest of the hash %s as it is", (before, during, after) => {
    const clean = before.replace("grid=old&", "");
    window.history.replaceState(null, "", clean);
    const api = mount();
    if (clean !== before) {
      travel(before.replace("old", written({})));
    }
    act(() => void api.setSort(byAmount));
    settle();
    const entry = written({ ...api.getState() });
    expect(window.location.hash).toBe(during.replace("X", entry));
    travel(during.replace("X", "broken!!!"));
    expect(window.location.hash).toBe(after);
  });

  it("reads its entry behind the path of a router", () => {
    window.history.replaceState(null, "", `#/items?tab=1&grid=${written({ sort: byAmount })}`);
    expect(mount().getState().sort).toEqual(byAmount);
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
    // Deserializes fine (valid version + structure) but hides every column, which applyState rejects.
    const serialized = encodeHashPayload({
      version: 3,
      columns: { order: ["amount"], widths: {}, hidden: ["amount"], pinned: {} },
      sort: [],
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

  it("INV-5 an entry with a filter of a column that is gone loses it by name, and keeps the rest", () => {
    const serialized = encodeHashPayload({
      version: 3,
      columns: { order: ["amount"], widths: {}, hidden: [], pinned: {} },
      sort: [{ field: "amount", direction: "desc" }],
      columnFilters: { nonexistent: { op: "eq", value: 1 } },
    });
    window.location.hash = `#grid=${serialized}`;
    const warnings: unknown[] = [];
    const { result } = renderHook(() => {
      const api = useGridApi<Row>({ adapter: makeAdapter(), getRowId });
      api.events.warning.subscribe((event) => warnings.push(event));
      useUrlState<Row>(api);
      return api;
    });
    expect(warnings).toMatchObject([
      { kind: "column-filter-dropped", facet: "columnFilters", columnId: "nonexistent" },
    ]);
    expect(result.current.getState().sort).toEqual([{ field: "amount", direction: "desc" }]);
    expect(window.location.hash).toContain("grid=");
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
      columns: { order: ["amount"], widths: {}, hidden: ["amount"], pinned: {} },
      sort: [],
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
