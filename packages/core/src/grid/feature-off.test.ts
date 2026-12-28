/** One rule for a feature that is off: every option, on a grid that was made without any. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { createGrid } from "./create-grid";
import type { GridApi } from "./grid-api";

interface Row {
  id: string;
  n: number;
}

const make = (): GridApi<Row> =>
  createGrid<Row>({
    adapter: new InMemoryAdapter<Row>({
      rows: [{ id: "a", n: 1 }],
      columns: [{ id: "n", field: "n", type: "number" }],
      getRowId: (row) => row.id,
    }),
    getRowId: (row) => row.id,
  });

type Result = { readonly ok: boolean; readonly error?: { kind: string; message: string } };

interface Feature {
  /** What the message has to say: the option and its value. */
  readonly pass: string;
  /** What an app can call to change something. */
  readonly commands: Record<string, (api: GridApi<Row>) => Result | Promise<Result>>;
  /** What it can read, and what that gives. */
  readonly readers?: Record<string, [(api: GridApi<Row>) => unknown, unknown]>;
  /** Events that never fire. */
  readonly events?: readonly ("viewApplied" | "rowRemoved")[];
}

const FEATURES: Record<string, Feature> = {
  selection: {
    pass: "selection: scopedSelection()",
    commands: {
      setSelection: (api) => api.setSelection(api.getSelection()),
      selectAllMatching: (api) => api.selectAllMatching(),
      setSelectionPolicy: (api) => api.setSelectionPolicy({}),
      selectRows: (api) => api.selectRows(["a"]),
      deselectRows: (api) => api.deselectRows(["a"]),
      clearSelection: (api) => api.clearSelection(),
    },
    readers: {
      getSelectionCount: [(api) => api.getSelectionCount(), { value: 0, precision: "exact" }],
      isRowSelected: [(api) => api.isRowSelected("a"), false],
      getSelectedRows: [(api) => api.getSelectedRows(), { rows: [], missingIds: [] }],
    },
  },
  childRows: {
    pass: "childRows: childRows()",
    commands: {
      toggleChildren: (api) => api.toggleChildren("a"),
      retryChildren: (api) => api.retryChildren("a"),
      invalidateRow: (api) => api.invalidateRow("a"),
    },
    readers: { getChildRowsState: [(api) => api.getChildRowsState("a"), undefined] },
  },
  keepOnTop: {
    pass: "keepOnTop: keepOnTop()",
    commands: {
      keepOnTop: (api) => api.keepOnTop(["a"]),
      releaseKeepOnTop: (api) => api.releaseKeepOnTop(),
    },
    readers: { getKeepOnTopIds: [(api) => api.getKeepOnTopIds(), []] },
  },
  live: {
    pass: "live: deferredLive()",
    commands: {
      setLiveMode: (api) => api.setLiveMode("apply"),
      applyPending: (api) => api.applyPending(),
      markStale: (api) => api.markStale(),
      "highlight with ttlMs": (api) => api.highlight(["a"], "new", { ttlMs: 10 }),
    },
  },
  viewState: {
    pass: "viewState: viewState()",
    commands: {
      applyViewState: (api) => api.applyViewState({}),
      resetViewState: (api) => api.resetViewState(),
    },
    readers: {
      getViewState: [(api) => api.getViewState(), undefined],
      getDefaultViewState: [(api) => api.getDefaultViewState(), undefined],
      subscribeViewState: [(api) => api.subscribeViewState(() => {})(), undefined],
    },
    events: ["viewApplied"],
  },
  querySurface: {
    pass: "querySurface: querySurface()",
    commands: {
      setSearch: (api) => api.setSearch("x"),
      flushQuery: (api) => api.flushQuery(),
      setFilterSlot: (api) => api.setFilterSlot("view", undefined),
      validateFilter: (api) => api.validateFilter({ kind: "and", children: [] }),
      setParams: (api) => api.setParams({}),
      setComputedColumns: (api) => api.setComputedColumns([]),
    },
    readers: {
      getSearch: [(api) => api.getSearch(), undefined],
      getParams: [(api) => api.getParams(), undefined],
      getFilterSlots: [(api) => api.getFilterSlots(), {}],
    },
  },
  totals: {
    pass: "totals: totals()",
    commands: { setTotals: (api) => api.setTotals(undefined) },
    readers: { "snapshot.totals": [(api) => api.getSnapshot().totals, undefined] },
  },
  openRow: { pass: "openRow: trackOpenRow()", commands: {}, events: ["rowRemoved"] },
  exporter: {
    pass: "exporter: blockExport()",
    commands: { exportData: (api) => api.exportData({ format: "csv", columns: ["n"] }) },
  },
  copier: {
    pass: "copier: cellCopy()",
    commands: {
      copyCells: async (api) => {
        const { outcome, cells, error } = await api.copyCells!();
        expect({ outcome, cells }).toEqual({ outcome: "failed", cells: 0 });
        return error ? { ok: false, error } : { ok: true };
      },
    },
  },
  detailRows: {
    pass: "detailRows: true",
    commands: {
      toggleDetail: (api) => api.toggleDetail("a"),
      setDetailExpansion: (api) => api.setDetailExpansion(["a"]),
      setRenderRowHeight: (api) => api.setRenderRowHeight("a", 10),
    },
  },
};

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => warn.mockRestore());

describe.each(Object.entries(FEATURES))("a grid without %s", (_, feature) => {
  const text = `Pass \`${feature.pass}\` to useGridApi or createGrid.`;

  it.each(Object.entries(feature.commands))("%s returns an error that names it", async (_, run) => {
    const api = make();
    expect(await run(api)).toMatchObject({
      ok: false,
      error: { kind: "validation", message: text },
    });
    api.destroy();
  });

  if (feature.readers) {
    it.each(Object.entries(feature.readers))("%s gives nothing", (_, [read, expected]) => {
      const api = make();
      expect(read(api)).toEqual(expected);
      api.destroy();
    });
  }

  if (feature.events) {
    it.each(feature.events)("events.%s is there and never fires", (name) => {
      const api = make();
      const off = api.events[name].subscribe(() => expect.unreachable());
      off();
      api.destroy();
    });
  }
});

describe("what goes on working", () => {
  it("highlights without the class timing out, and says why, once", () => {
    const api = make();
    api.highlight(["a"], "new", { ttlMs: 10 });
    api.highlight(["a"], "new", { ttlMs: 10 });
    expect(api.getSnapshot().highlights.get("a")).toEqual(new Set(["new"]));
    expect(warn).toHaveBeenCalledTimes(1);
    expect(api.highlight(["a"], "old")).toEqual({ ok: true, value: undefined });
    api.destroy();
  });

  it("says once on the console that there are no saved views", () => {
    const api = make();
    api.getViewState();
    api.getDefaultViewState();
    expect(warn.mock.calls).toEqual([
      ["[bmesh] Pass `viewState: viewState()` to useGridApi or createGrid."],
    ]);
    api.destroy();
  });
});
