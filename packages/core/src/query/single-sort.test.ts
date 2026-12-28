import { describe, expect, it } from "vitest";
import { createGrid } from "../grid/create-grid";
import type { GridWarningEvent } from "../grid/events";
import type { GridState } from "../grid/grid-state";
import { defaultInMemoryCapabilities } from "../adapter/capabilities";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { scopedSelection } from "../selection/selection-store";
import { viewState } from "../view-state/view-state-controller";

interface Row {
  id: string;
  name: string;
  amount: number;
}
const rows: Row[] = [
  { id: "1", name: "b", amount: 1 },
  { id: "2", name: "a", amount: 2 },
  { id: "3", name: "c", amount: 3 },
];
const adapterWith = (multi: boolean) =>
  new InMemoryAdapter<Row>({
    rows,
    columns: [
      { id: "name", field: "name", type: "string" },
      { id: "amount", field: "amount", type: "number" },
    ],
    getRowId: ({ id }) => id,
    capabilities: { ...defaultInMemoryCapabilities(), sorting: { enabled: true, multi } },
  });
const byName = { field: "name", direction: "asc" } as const;
const byAmount = { field: "amount", direction: "desc" } as const;

const setup = (multi = false, initial: Partial<GridState<Row>> = {}) => {
  const base = createGrid<Row>({ adapter: adapterWith(true), getRowId: ({ id }) => id });
  const state = { ...base.getState(), ...initial };
  base.destroy();
  const grid = createGrid<Row>({
    adapter: adapterWith(multi),
    getRowId: ({ id }) => id,
    initialState: state,
    viewState: viewState(),
    selection: scopedSelection(),
    // An initial state is warned of when the grid starts: somebody has to listen by then.
    enabled: false,
  });
  const warnings: GridWarningEvent[] = [];
  grid.events.warning.subscribe((event) => warnings.push(event));
  grid.start();
  const settle = async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
    const { queryState } = grid.getSnapshot();
    expect(queryState.kind).toBe("success");
    return grid.getSnapshot().rowIdByIndex;
  };
  return { grid, warnings, settle, state };
};
const lost = {
  kind: "column-filter-dropped",
  facet: "sort",
  columnId: "amount",
  reason: "single-sort",
  message: 'The adapter does not declare "capabilities.sorting.multi".',
};

describe("INV-5 a state with two sorts where the adapter takes one", () => {
  it("an `initialState` keeps the first, and says what is lost", async () => {
    const { grid, warnings, settle } = setup(false, { sort: [byName, byAmount] });
    expect(await settle()).toEqual(["2", "1", "3"]);
    expect(grid.getState().sort).toEqual([byName]);
    expect(warnings).toEqual([lost]);
    grid.destroy();
  });

  it.each(["a whole state", "a patch"])("`applyState` of %s does the same", async (how) => {
    const { grid, warnings, settle, state } = setup();
    await settle();
    const sort = [byName, byAmount];
    const result =
      how === "a patch"
        ? grid.applyState({ sort }, { partial: true })
        : grid.applyState({ ...state, sort });
    expect(result.ok).toBe(true);
    expect(await settle()).toEqual(["2", "1", "3"]);
    expect(grid.getState().sort).toEqual([byName]);
    expect(warnings).toEqual([lost]);
    grid.destroy();
  });

  it("a saved view reports the sort that it loses", async () => {
    const { grid, settle } = setup();
    await settle();
    const view = {
      ...grid.getViewState(),
      sort: [
        { columnId: "gone", direction: "asc" },
        { columnId: "name", direction: "asc" },
        { columnId: "amount", direction: "desc" },
      ],
    } as const;
    const result = grid.applyViewState(view);
    expect(result.ok && result.value.dropped.map(({ facet, ref }) => `${facet}:${ref}`)).toEqual([
      "sort:gone",
      "sort:amount",
    ]);
    expect(await settle()).toEqual(["2", "1", "3"]);
    expect(grid.applyViewState(view, { onUnknownRef: "error" }).ok).toBe(false);
    grid.destroy();
  });

  it("an adapter that is swapped in keeps the first too", async () => {
    const { grid, warnings, settle } = setup(true, { sort: [byName, byAmount] });
    await settle();
    expect(warnings).toEqual([]);
    expect(grid.setAdapter(adapterWith(false)).ok).toBe(true);
    await settle();
    expect(grid.getState().sort).toEqual([byName]);
    expect(warnings).toEqual([lost]);
    grid.destroy();
  });

  it("keeps a select-all of the state: a sort less shows the same rows", async () => {
    const { grid, settle, state } = setup();
    await settle();
    grid.selectAllMatching();
    const { selection } = grid.getState();
    grid.clearSelection();
    expect(grid.applyState({ ...state, selection, sort: [byName, byAmount] }).ok).toBe(true);
    await settle();
    expect(grid.getSelectionCount()).toEqual({ value: 3, precision: "exact" });
    grid.destroy();
  });

  it("loses nothing where the adapter takes several", async () => {
    const { grid, warnings, settle } = setup(true, { sort: [byName, byAmount] });
    await settle();
    expect(grid.getState().sort).toEqual([byName, byAmount]);
    expect(warnings).toEqual([]);
    grid.destroy();
  });
});
