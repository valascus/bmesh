// @vitest-environment happy-dom

// Every option of `useGridApi` has a class: it recreates the grid, it follows its prop, or it is read
// once and says so when it changes. A new option does not typecheck until it is named here.
import {
  blockExport,
  childRows,
  createRequestScheduler,
  deferredLive,
  keepOnTop,
  querySurface,
  scopedSelection,
  totals,
  trackOpenRow,
  viewState,
} from "@bmesh/core";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cellCopy } from "../interactions/cell-copy";
import type { GridEditing } from "../types/grid-editing";
import { makeCountingAdapter, settleReal, testGetRowId, type TestRow } from "./test-adapters";
import { useGridApi, type UseGridApiOptions } from "./use-grid-api";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

type Options = UseGridApiOptions<TestRow>;
/** A read-once option with two values that differ. Each call gives new objects. */
type Once<K extends keyof Options> = () => readonly [Options[K], Options[K]];
type Classes = { [K in keyof Required<Options>]: "key" | "follows" | Once<K> };

const scheduler = createRequestScheduler({ maxConcurrent: 2 });
const editing = (): GridEditing<TestRow> => ({
  connectGrid: (adapter, make) => make(adapter),
  bindGrid: () => () => undefined,
});

const CLASSES: Classes = {
  gridKey: "key",
  adapter: "follows",
  columns: "follows",
  enabled: "follows",
  locale: "follows",
  messages: "follows",
  columnGroups: "follows",
  pinnedTop: "follows",
  pinnedBottom: "follows",
  rowClassName: "follows",
  rowClassRules: "follows",
  rowStyle: "follows",
  density: "follows",
  look: "follows",
  selectionPolicy: "follows",
  interaction: "follows",
  clock: "follows",
  announcer: "follows",
  getTestId: "follows",
  portalContainer: "follows",
  // Its own warning, after the start: "getRowId-changed".
  getRowId: () => [testGetRowId, (row) => `x${row.id}`],
  initialState: () => [{}, { sort: [{ field: "amount", direction: "asc" }] }],
  rowHeight: () => [32, 40],
  detailRows: () => [false, true],
  detailRowEstimatedHeight: () => [50, 60],
  prefetchRows: () => [50, 60],
  overscanRows: () => [5, 6],
  maxRowsPerRequest: () => [100, 200],
  maxLoadedRows: () => [1000, 2000],
  initialRange: () => [
    { kind: "offset", offset: 0, limit: 10 },
    { kind: "offset", offset: 0, limit: 20 },
  ],
  initialViewport: () => [{ rowHeight: 32 }, { rowHeight: 40 }],
  scrollOnQueryChange: () => ["top", "keep"],
  filterDebounceMs: () => [1, 2],
  patchQueue: () => [{ maxQueueSize: 100 }, { maxQueueSize: 200 }],
  blockCache: () => [{ maxBlocks: 10 }, { maxBlocks: 11 }],
  requestScheduler: () => [scheduler, createRequestScheduler({ maxConcurrent: 2 })],
  deferUntilSized: () => [true, false],
  selection: () => [undefined, scopedSelection()],
  childRows: () => [undefined, childRows()],
  keepOnTop: () => [undefined, keepOnTop()],
  querySurface: () => [undefined, querySurface()],
  openRow: () => [undefined, trackOpenRow()],
  exporter: () => [undefined, blockExport()],
  copier: () => [undefined, cellCopy()],
  viewState: () => [undefined, viewState()],
  live: () => [undefined, deferredLive()],
  totals: () => [undefined, totals()],
  editing: () => [undefined, editing()],
};

const onceNames = (Object.keys(CLASSES) as (keyof Options)[]).filter(
  (name) => typeof CLASSES[name] === "function",
);

const warnings = async (
  first: Partial<Options>,
  then: () => Partial<Options>,
): Promise<string[]> => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const { adapter } = makeCountingAdapter();
  const view = renderHook(
    (options: Partial<Options>) =>
      useGridApi<TestRow>({ adapter, getRowId: testGetRowId, ...options }),
    { initialProps: first },
  );
  await act(async () => settleReal());
  view.rerender(then());
  view.rerender(then());
  view.unmount();
  const said = warn.mock.calls.map(([text]) => String(text));
  warn.mockRestore();
  return said.filter((text) => /option-ignored|getRowId-changed/.test(text));
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("a change of an option that is read once", () => {
  it.each(onceNames)("%s warns once", async (name) => {
    const values = CLASSES[name] as Once<typeof name>;
    const [a, b] = values();
    const said = await warnings({ [name]: a } as Partial<Options>, () => ({
      [name]: b,
    }));
    const code = name === "getRowId" ? "getRowId-changed" : `option-ignored:${name}`;
    expect(said.filter((text) => text.includes(code))).toHaveLength(1);
  });

  it("an option that is made anew with the same content says nothing", async () => {
    const all = (): Partial<Options> =>
      Object.fromEntries(
        onceNames
          // These are told apart by identity: a scheduler and an editing have a state, `getRowId` is a function.
          .filter((name) => !["requestScheduler", "editing", "getRowId"].includes(name))
          .map((name) => [name, (CLASSES[name] as Once<typeof name>)()[1]]),
      );
    expect(await warnings(all(), all)).toEqual([]);
  });
});
