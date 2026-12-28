import { describe, expect, it, vi } from "vitest";
import type { Adapter } from "../adapter/adapter";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { createManualScheduler } from "../testing/manual-scheduler";
import { EMPTY_SELECTION_STATE } from "../selection/sel";
import { createGrid } from "./create-grid";
import { type GridStateV3, versionError } from "./grid-state";
import { deserializeState } from "./state-codec";

interface Row {
  id: string;
  amount: number;
}

const current = (): GridStateV3<Row> => ({
  version: 3,
  columns: { order: ["amount"], widths: {}, hidden: [], pinned: {} },
  sort: [{ field: "amount", direction: "desc" }],
  aggregations: [{ field: "amount", function: "sum", as: "total" }],
  expandedGroups: [],
  expandedDetail: [],
  selection: EMPTY_SELECTION_STATE,
});

const adapter = (): Adapter<Row> =>
  new InMemoryAdapter<Row>({
    rows: [{ id: "a", amount: 1 }],
    getRowId: (row) => row.id,
    columns: [{ id: "amount", field: "amount", type: "number" }],
  });

const grid = (initialState?: GridStateV3<Row>) =>
  createGrid({
    adapter: adapter(),
    getRowId: (row) => row.id,
    scheduler: createManualScheduler(),
    enabled: false,
    ...(initialState && { initialState }),
  });

const old = (version: number) => ({ ...current(), version }) as unknown as GridStateV3<Row>;

describe("the version of a saved state", () => {
  it("reads the current version and a state without one", () => {
    expect(versionError(current())).toBeUndefined();
    expect(versionError({})).toBeUndefined();
  });

  it.each([1, 2, 4])("refuses version %i and says so", (version) => {
    expect(versionError({ version })).toContain(`version ${version}`);
  });

  it("applyState loads a current state as before, and leaves the app's object alone", () => {
    const t = grid();
    const saved = current();
    const columns = saved.columns;
    expect(t.applyState(saved)).toEqual({ ok: true, value: undefined });
    expect(t.getState().sort).toEqual(saved.sort);
    expect(t.getState().aggregations).toEqual(saved.aggregations);
    expect(saved.columns).toBe(columns);
  });

  it.each([1, 2])("applyState refuses version %i and changes nothing", (version) => {
    const t = grid();
    const before = t.getState();
    const result = t.applyState(old(version));
    expect(result).toMatchObject({ ok: false, error: { kind: "validation" } });
    expect(result.ok || result.error.message).toContain(`version ${version}`);
    expect(t.getState()).toEqual(before);
  });

  it.each([1, 2])("an initialState of version %i is ignored, with the reason", (version) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const t = grid(old(version));
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(`version ${version}`));
    expect(t.getState().sort).toBeUndefined();
    warn.mockRestore();
  });

  it.each([1, 2])("deserializeState refuses version %i", (version) => {
    const serialized = btoa(JSON.stringify({ version }));
    const result = deserializeState<Row>(serialized);
    expect(result).toMatchObject({ ok: false, error: { kind: "validation" } });
    // What `useUrlState` reads to report the reason "version".
    expect(result.ok || result.error.message).toContain("unknown version");
  });
});
