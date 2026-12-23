import { afterEach, describe, expect, it, vi } from "vitest";
import { createGrid } from "../grid/create-grid";
import { GridConfigError } from "../grid/grid-config-error";
import type { CreateGridOptions } from "../grid/grid-api";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { diffViewState, type ViewState } from "./view-state";
import { viewState } from "./view-state-controller";

interface Row {
  id: string;
  amount: number;
}
const rows: Row[] = Array.from({ length: 20 }, (_, i) => ({ id: `r${i}`, amount: i }));

const setup = (options: Partial<CreateGridOptions<Row>> = {}) => {
  const adapter = new InMemoryAdapter<Row>({
    rows,
    columns: [
      { id: "id", field: "id", type: "string" },
      { id: "amount", field: "amount", type: "number" },
    ],
    getRowId: (row) => row.id,
  });
  const getRows = vi.spyOn(adapter, "getRows");
  const api = createGrid<Row>({ adapter, getRowId: (row) => row.id, ...options });
  return { api, getRows };
};
const saved = (patch: Partial<ViewState> = {}): ViewState => ({
  ...setup({ viewState: viewState(), enabled: false }).api.getDefaultViewState(),
  sort: [{ columnId: "amount", direction: "desc" }],
  ...patch,
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe.each(["development", "production"])("view state is opt-in (%s)", (mode) => {
  it("T-VS-18 without the option reading throws and applying is refused: no empty view to save", () => {
    vi.stubEnv("NODE_ENV", mode);
    const { api } = setup();
    for (const read of [
      () => api.getViewState(),
      () => api.getDefaultViewState(),
      () => api.subscribeViewState(() => {}),
    ]) {
      expect(read).toThrow(GridConfigError);
      expect(read).toThrow("viewState: viewState()");
    }
    for (const result of [api.applyViewState(saved()), api.resetViewState()]) {
      expect(result).toMatchObject({ ok: false, error: { kind: "validation" } });
    }
    expect(api.getState().sort ?? []).toEqual([]);
  });

  it("T-VS-18 `initial` is in the first request, and no second one follows", async () => {
    vi.stubEnv("NODE_ENV", mode);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const { api, getRows } = setup({ viewState: viewState({ initial: saved() }) });
    await vi.waitFor(() => expect(api.getSnapshot().rows.length).toBeGreaterThan(0));
    expect(getRows).toHaveBeenCalledTimes(1);
    expect(getRows.mock.calls[0]![0].sort).toEqual([{ field: "amount", direction: "desc" }]);
    expect(api.getViewState().sort).toEqual([{ columnId: "amount", direction: "desc" }]);
    expect(errors).not.toHaveBeenCalled();
  });

  it("T-VS-18 a view that is rejected or loses something at the start says so", () => {
    vi.stubEnv("NODE_ENV", mode);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    setup({ viewState: viewState({ initial: { version: 99 } }) });
    expect(errors).toHaveBeenCalledTimes(1);
    expect(errors.mock.calls[0]![0]).toMatch(/^\[bmesh\] viewState\.initial was rejected: /);

    errors.mockClear();
    const { api } = setup({
      viewState: viewState({
        initial: saved({ filters: { gone: { op: "eq", value: "x" } } as ViewState["filters"] }),
      }),
    });
    expect(errors).toHaveBeenCalledTimes(1);
    expect(errors.mock.calls[0]![0]).toContain("filters:gone");
    expect(api.getViewState().sort).toEqual([{ columnId: "amount", direction: "desc" }]);
  });
});

it("T-VS-18 no saved view yet (`null` or `undefined`) is not an error", () => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  for (const initial of [null, undefined]) {
    const { api } = setup({ viewState: viewState({ initial }) });
    expect(api.getViewState()).toEqual(api.getDefaultViewState());
  }
  expect(errors).not.toHaveBeenCalled();
});

describe("T-VS-37 a default view of the page's own", () => {
  const sort = [{ columnId: "amount", direction: "desc" }] as const;

  it("opens the grid, in the first request, and is what Reset goes back to", async () => {
    const { api, getRows } = setup({ viewState: viewState({ defaults: { sort } }) });
    await vi.waitFor(() => expect(getRows).toHaveBeenCalled());
    expect(getRows.mock.calls[0]![0].sort).toEqual([{ field: "amount", direction: "desc" }]);
    expect(api.getDefaultViewState().sort).toEqual(sort);
    // As the page opens, nothing is changed.
    expect(diffViewState(api.getViewState(), api.getDefaultViewState())).toEqual([]);

    api.setSort([]);
    api.setColumnVisibility("id", false);
    expect(diffViewState(api.getViewState(), api.getDefaultViewState())).toEqual([
      "hidden",
      "sort",
    ]);
    expect(api.resetViewState().ok).toBe(true);
    expect(diffViewState(api.getViewState(), api.getDefaultViewState())).toEqual([]);
    expect(api.getViewState().sort).toEqual(sort);
    api.destroy();
  });

  it("a saved view goes before it, also one without a sort", () => {
    const initial = saved({ sort: [] });
    const { api } = setup({ viewState: viewState({ initial, defaults: { sort } }) });
    expect(api.getViewState().sort).toEqual([]);
    expect(diffViewState(api.getViewState(), api.getDefaultViewState())).toEqual(["sort"]);
    api.destroy();
  });

  it("without it the default is as before: the columns as they are defined, and no sort", () => {
    const { api } = setup({ viewState: viewState() });
    expect(api.getDefaultViewState()).toMatchObject({ sort: [], groupBy: [], filters: {} });
    api.destroy();
  });
});
