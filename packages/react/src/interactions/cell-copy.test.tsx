import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createGrid,
  deferredLive,
  editSeamsOf,
  InMemoryAdapter,
  type Adapter,
  type CopyCellsResult,
  type CreateGridOptions,
  type GridApi,
  type LivePatch,
  scopedSelection,
} from "@bmesh/core";
import { BMeshParts } from "../components/parts";
import { initGridOptions } from "../hooks/grid-options";
import { settleReal } from "../hooks/test-adapters";
import { selectionColumn } from "../selection/selection-column";
import { cellCopy, type CellCopyOptions } from "./cell-copy";
import { internalOf } from "../internal-api";

interface Row {
  id: string;
  payee: string;
  amount: string;
  status: string;
  booked: string;
}
const rowsOf = (count: number): Row[] =>
  Array.from({ length: count }, (_, i) => ({
    id: `r${i}`,
    payee: `Payee ${i}`,
    amount: `-${1000 + i}.50`,
    status: i % 2 ? "open" : "closed",
    booked: `2026-01-${String(1 + (i % 28)).padStart(2, "0")}`,
  }));

const originalClipboard = Object.getOwnPropertyDescriptor(Navigator.prototype, "clipboard");
const setClipboard = (clipboard: unknown): void =>
  void Object.defineProperty(Navigator.prototype, "clipboard", {
    configurable: true,
    get: () => clipboard,
  });
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  if (originalClipboard) {
    Object.defineProperty(Navigator.prototype, "clipboard", originalClipboard);
  } else Reflect.deleteProperty(Navigator.prototype, "clipboard");
});

const rowIn = (root: Element, rowId: string): Element | null =>
  root.querySelector(`[data-bmesh-row-id="${rowId}"]`);

interface Options {
  readonly rows?: Row[];
  readonly copy?: CellCopyOptions;
  readonly grid?: Partial<CreateGridOptions<Row>>;
  readonly tweak?: (adapter: Adapter<Row>) => Adapter<Row>;
}
const mount = async ({
  rows = rowsOf(4),
  copy = {},
  grid = {},
  tweak = (a) => a,
}: Options = {}) => {
  const written: string[] = [];
  setClipboard({ writeText: async (text: string) => void written.push(text) });
  const inner = new InMemoryAdapter<Row>({
    rows,
    columns: [
      { id: "id", field: "id", type: "string", header: "Reference" },
      { id: "payee", field: "payee", type: "string" },
      { id: "amount", field: "amount", type: "currency" },
      { id: "actions", type: "actions", actions: [] },
      { id: "status", field: "status", type: "enum", values: ["open", "closed"] },
      { id: "booked", field: "booked", type: "string" },
    ],
    getRowId: (row) => row.id,
  });
  const results: CopyCellsResult[] = [];
  /**
   * What the grid says, without the number of rows and of selected cells: it says those when a load, or
   * the selection, has rested for a while, which on a busy computer is after the copy.
   */
  const said: string[] = [];
  const isCount = (message: string): boolean =>
    /^\d+ (rows? loaded|cells? selected)$/.test(message);
  const api: GridApi<Row> = createGrid<Row>({
    adapter: tweak(inner),
    getRowId: (row) => row.id,
    enabled: false,
    selection: scopedSelection(),
    copier: cellCopy({ ...copy, onCopy: (result) => void results.push(result) }),
    initialViewport: { containerHeight: 320 },
    columns: [
      { id: "status", enumLabels: { open: "To do", closed: "Done" } },
      { id: "amount", formatValue: (value) => `£${String(value)}` },
    ],
    ...grid,
  });
  initGridOptions(api, { announcer: (message) => void (isCount(message) || said.push(message)) });
  const view = render(
    <BMeshParts.Root api={api}>
      <BMeshParts.Grid aria-label="Items">
        <BMeshParts.Header />
        <BMeshParts.Body />
      </BMeshParts.Grid>
    </BMeshParts.Root>,
  );
  await act(async () => {
    api.start();
    await settleReal();
  });
  /** Waits until a row is drawn: a busy computer draws late. */
  const drawn = (rowId: string): Promise<void> =>
    vi.waitFor(() => act(async () => expect(rowIn(view.container, rowId), rowId).not.toBeNull()), {
      timeout: 4_000,
    });
  await drawn(api.getSnapshot().rowIdByIndex[0] ?? "r0");
  const select = (from: [string, string], to = from) =>
    act(() => {
      api.focusCell(...to);
      api.setCellRanges([
        {
          anchor: { rowId: from[0], columnId: from[1] },
          focus: { rowId: to[0], columnId: to[1] },
        },
      ]);
    });
  const element = view.container.querySelector<HTMLElement>('[role="grid"],[role="treegrid"]')!;
  const target = (): HTMLElement => element.querySelector<HTMLElement>('[tabindex="0"]') ?? element;
  /** The focus is on the cell that was selected: the keys are for that one. */
  const arrived = (): Promise<void> =>
    vi.waitFor(
      () =>
        act(async () => {
          const { focusedCell } = api.getSnapshot();
          const at = target().closest("[data-bmesh-row-id]")?.getAttribute("data-bmesh-row-id");
          expect(at).toBe(focusedCell?.rowId);
          const column = target().getAttribute("data-bmesh-column-id");
          expect(column).toBe(focusedCell?.columnId);
        }),
      { timeout: 4_000 },
    );
  /** Ctrl+C, and what came of it. */
  const press = async (): Promise<boolean> => {
    await arrived();
    const before = results.length;
    let wasLeft = false;
    await act(async () => {
      wasLeft = fireEvent.keyDown(target(), { key: "c", ctrlKey: true });
      for (let i = 0; i < 50 && results.length === before && !wasLeft; i += 1) await settleReal();
    });
    return wasLeft;
  };
  return { api, inner, written, results, said, select, press, arrived, drawn, element, view };
};

describe("T-EX-01 copying cells", () => {
  it("copies the real value of one cell, and of a range, as tab-separated text", async () => {
    const { select, press, written, results, said } = await mount();
    select(["r1", "amount"]);
    await press();
    select(["r2", "booked"], ["r1", "payee"]);
    await press();
    expect(written).toEqual([
      "-1001.50",
      // The column of the actions is on screen: an empty cell, so that the others stay in their columns.
      "Payee 1\t-1001.50\t\tTo do\t2026-01-02\r\nPayee 2\t-1002.50\t\tDone\t2026-01-03",
    ]);
    expect(results.map(({ outcome, cells, rows }) => [outcome, cells, rows])).toEqual([
      ["copied", 1, 1],
      ["copied", 10, 2],
    ]);
    expect(said.slice(-2)).toEqual(["Copied 1 cell", "Copied 10 cells"]);
  });

  it("T-EX-23 leaves the checkboxes out, with the copier and without it", async () => {
    for (const grid of [{}, { copier: undefined }]) {
      const { api, select, press, written, arrived } = await mount({
        grid: { columns: [selectionColumn<Row>()], ...grid } as Partial<CreateGridOptions<Row>>,
      });
      const first = api.getSnapshot().columnLayout.visibleStart[0]!.id;
      select(["r1", first], ["r2", "payee"]);
      if ("copier" in grid) {
        await arrived();
        await act(async () => {
          fireEvent.keyDown(document.activeElement!, { key: "c", ctrlKey: true });
          await settleReal();
        });
      } else await press();
      expect(written).toEqual(["r1\tPayee 1\r\nr2\tPayee 2"]);
      cleanup();
    }
  });

  it("prefers copyValue, quotes tabs and line ends, and guards text only", async () => {
    const rows = rowsOf(3).map((row, i) => ({ ...row, payee: ["a\tb", '"x"\ny', "=1"][i]! }));
    const { select, press, written } = await mount({
      rows,
      tweak: (adapter) =>
        Object.assign(Object.create(adapter) as Adapter<Row>, {
          columns: adapter.columns.map((column) =>
            column.id === "id" ? { ...column, copyValue: (row: Row) => `#${row.id}` } : column,
          ),
          getRows: adapter.getRows.bind(adapter),
          subscribe: adapter.subscribe!.bind(adapter),
        }),
    });
    select(["r0", "id"], ["r2", "amount"]);
    await press();
    expect(written).toEqual([
      '#r0\t"a\tb"\t-1000.50\r\n#r1\t"""x""\ny"\t-1001.50\r\n#r2\t\'=1\t-1002.50',
    ]);
  });

  it("copies the saved value of a cell that is not saved, and says so", async () => {
    const { api, select, press, written, results, said } = await mount();
    const seams = editSeamsOf(api);
    seams.attachEditController({ canEdit: () => true, activate: () => false });
    seams.setCellEditState("r1", "payee", { phase: "error", draft: "New", token: 1 });
    select(["r1", "payee"], ["r2", "payee"]);
    await press();
    expect(written).toEqual(["Payee 1\r\nPayee 2"]);
    expect(results[0]!.unsavedCells).toBe(1);
    expect(said.at(-1)).toContain("1 has a change that is not saved");
  });

  it("leaves groups out and says so", async () => {
    const { api, select, press, written, results, said, drawn } = await mount();
    await act(async () => {
      api.setGroupBy([{ field: "status" }]);
      api.expandAllGroups();
      await settleReal();
    });
    await drawn("r2");
    select(["r2", "id"], ["r1", "id"]);
    await press();
    expect(written).toEqual(["r2\r\nr1"]);
    expect(results[0]).toMatchObject({ rows: 2, skippedRows: 1 });
    expect(said.at(-1)).toBe("Copied 2 cells; skipped 1 non-data rows");
  });
});

describe("T-EX-05 what comes of a copy", () => {
  it.each([
    ["has no clipboard", undefined],
    ["refuses", { writeText: () => Promise.reject(new Error("NotAllowedError")) }],
    [
      "throws",
      {
        writeText: () => {
          throw new Error("no focus");
        },
      },
    ],
  ])("is `blocked`, with the text for another try, when the browser %s", async (_, clipboard) => {
    const { select, press, results, said } = await mount();
    setClipboard(clipboard);
    select(["r1", "id"]);
    await press();
    expect(results).toEqual([
      { outcome: "blocked", cells: 0, rows: 0, skippedRows: 0, text: "r1" },
    ]);
    expect(said.at(-1)).toBe("Copy was blocked by the browser");
  });

  it("is `empty` without a focused cell, and over a column without values", async () => {
    const { api, select, press, results, said } = await mount();
    const empty = await act(() => api.copyCells!());
    expect(empty.outcome).toBe("empty");
    select(["r1", "actions"]);
    await press();
    expect(results.map(({ outcome }) => outcome)).toEqual(["empty", "empty"]);
    expect(said.at(-1)).toBe("Nothing selected to copy.");
  });

  it("is `failed` when the callback of a column throws", async () => {
    let isBroken = false;
    const { select, press, results } = await mount({
      grid: {
        columns: [
          {
            id: "bad",
            type: "custom",
            valueGetter: () => {
              if (isBroken) throw new Error("no rate");
              return 1;
            },
            formatValue: () => "-",
          },
        ],
      },
    });
    select(["r1", "id"], ["r1", "bad"]);
    isBroken = true;
    await press();
    expect(results[0]).toMatchObject({ outcome: "failed", error: { message: "Error: no rate" } });
  });

  it("leaves Ctrl+C to the browser while text is selected on the page", async () => {
    const { select, press, results, view } = await mount();
    select(["r1", "id"]);
    const text = document.createElement("p");
    text.textContent = "a note";
    view.container.append(text);
    getSelection()!.selectAllChildren(text);
    expect(await press()).toBe(true);
    expect(results).toEqual([]);
    // A press on a cell is about the cell again.
    fireEvent.pointerDown(
      view.container.querySelector('[data-bmesh-row-id="r1"] [data-bmesh-column-id="id"]')!,
    );
    expect(String(getSelection())).toBe("");
    expect(await press()).toBe(false);
    expect(results).toHaveLength(1);
  });

  it("leaves Ctrl+C to an input in the grid", async () => {
    const { select, results, element } = await mount();
    select(["r1", "id"]);
    const input = document.createElement("input");
    input.setAttribute("data-bmesh-editor", "");
    element.querySelector('[tabindex="0"]')!.append(input);
    expect(fireEvent.keyDown(input, { key: "c", ctrlKey: true })).toBe(true);
    expect(fireEvent(input, new Event("copy", { bubbles: true, cancelable: true }))).toBe(true);
    expect(results).toEqual([]);
  });

  it("says nothing after the grid is gone (INV-13)", async () => {
    const { select, said, view, results, element, arrived } = await mount();
    let write = (): void => {};
    setClipboard({ writeText: () => new Promise<void>((done) => (write = done)) });
    select(["r1", "id"]);
    await arrived();
    const before = said.length;
    fireEvent.keyDown(element.querySelector('[tabindex="0"]')!, { key: "c", ctrlKey: true });
    view.unmount();
    write();
    await settleReal();
    expect([said.length, results.length]).toEqual([before, 1]);
  });
});

/** The list scrolled from its top to `row`, whose rows are loaded then. */
const scrollTo = (api: GridApi<Row>, row: number) =>
  act(async () => {
    api.setViewport({ scrollTop: row * 32 });
    await settleReal();
    await settleReal();
  });

describe("T-EX-07 rows that are not loaded", () => {
  const remote = (adapter: Adapter<Row>, log: string[] = []): Adapter<Row> => ({
    capabilities: adapter.capabilities,
    columns: adapter.columns,
    getRows(query, ctx) {
      if (ctx?.reason?.kind === "aux") log.push(ctx.reason.op);
      return adapter.getRows(query, ctx);
    },
    subscribe: (observer) => adapter.subscribe!(observer),
  });

  it("reads them, and copies the range as one", async () => {
    const log: string[] = [];
    const { api, select, press, written, results } = await mount({
      rows: rowsOf(2_000),
      tweak: (adapter) => remote(adapter, log),
    });
    await scrollTo(api, 1_500);
    expect(api.getRow("r700")).toBeUndefined();
    select(["r5", "amount"], ["r1500", "amount"]);
    await press();
    expect(results[0]).toMatchObject({ outcome: "copied", rows: 1_496 });
    expect(written[0]!.split("\r\n")).toEqual(
      rowsOf(2_000)
        .slice(5, 1_501)
        .map(({ amount }) => amount),
    );
    expect(new Set(log)).toEqual(new Set(["resolve-range", "export"]));
  });

  it("keeps its corners in the cache when the rows between them leave it", async () => {
    const { api, select, press, results } = await mount({
      rows: rowsOf(2_000),
      grid: { blockCache: { maxBlocks: 4 }, prefetchRows: 10 },
      tweak: (adapter) => remote(adapter),
    });
    select(["r5", "id"]);
    await scrollTo(api, 600);
    await scrollTo(api, 1_200);
    act(() => {
      const { anchor } = api.getSnapshot().cellRanges![0]!;
      api.focusCell("r1200", "id");
      api.setCellRanges([{ anchor, focus: { rowId: "r1200", columnId: "id" } }]);
    });
    await scrollTo(api, 1_500);
    expect(api.getRow("r300")).toBeUndefined();
    expect(internalOf(api)._displayRows().indexOf("r5")).toBe(5);
    await press();
    expect(results[0]).toMatchObject({ outcome: "copied", rows: 1_196 });
    void select;
  });

  it("refuses more than 5,000 rows with words, and asks for nothing", async () => {
    const log: string[] = [];
    const { api, select, press, written, results, said } = await mount({
      rows: rowsOf(6_100),
      tweak: (adapter) => remote(adapter, log),
    });
    await scrollTo(api, 6_000);
    select(["r0", "id"], ["r6000", "id"]);
    await press();
    expect(results[0]!.outcome).toBe("refused");
    expect(said.at(-1)).toMatch(/^Copy up to 5,?000 rows at a time$/);
    expect([written, log]).toEqual([[], []]);
  });

  it("gives the clipboard a promise within the key press, and the last copy wins", async () => {
    let hold: (() => void) | undefined;
    const { api, select, written } = await mount({
      rows: rowsOf(1_000),
      tweak: (adapter) => ({
        ...remote(adapter),
        async getRows(query, ctx) {
          if (ctx?.reason?.kind === "aux") await new Promise<void>((go) => (hold = go));
          return adapter.getRows(query, ctx);
        },
      }),
    });
    const asked: Promise<Blob>[] = [];
    vi.stubGlobal(
      "ClipboardItem",
      class {
        constructor(readonly items: Record<string, Promise<Blob>>) {}
      },
    );
    setClipboard({
      writeText: async (text: string) => void written.push(text),
      write: async ([item]: { items: Record<string, Promise<Blob>> }[]) => {
        asked.push(item!.items["text/plain"]!);
        written.push(await (await item!.items["text/plain"]!).text());
      },
    });
    await scrollTo(api, 800);
    select(["r1", "id"], ["r800", "id"]);
    const older = api.copyCells!();
    expect(asked).toHaveLength(1);
    select(["r800", "id"]);
    const newer = await act(() => api.copyCells!());
    hold?.();
    expect([(await older).outcome, newer.outcome]).toEqual(["aborted", "copied"]);
    await settleReal();
    // Written again once the browser is done with the older one, in case that one comes later.
    expect(new Set(written)).toEqual(new Set(["r800"]));
  });

  it("does not say `scroll to load them` when it is the server that has nothing there", async () => {
    const { api, select, press, results, said } = await mount({
      rows: rowsOf(1_000),
      tweak: (adapter) => ({
        ...remote(adapter),
        getRows: async (query, ctx) =>
          ctx?.reason?.kind === "aux"
            ? { ok: false, error: { kind: "not-found", status: 404, message: "Gone" } }
            : adapter.getRows(query, ctx),
      }),
    });
    await scrollTo(api, 800);
    select(["r1", "id"], ["r800", "id"]);
    await press();
    expect(results[0]).toMatchObject({ outcome: "failed", error: { kind: "not-found" } });
    expect(said.at(-1)).toBe("The rows could not be read. Nothing was copied.");
  });

  it("is `failed` when the rows cannot be read, `aborted` when the view changes", async () => {
    let act_: (() => void) | undefined;
    const { api, select, press, results, said, written } = await mount({
      rows: rowsOf(1_000),
      tweak: (adapter) => ({
        ...remote(adapter),
        getRows: async (query, ctx) => {
          if (ctx?.reason?.kind !== "aux") return adapter.getRows(query, ctx);
          if (act_) {
            act_();
            return adapter.getRows(query, ctx);
          }
          return { ok: false, error: { kind: "network", message: "Gone", retryable: true } };
        },
      }),
    });
    await scrollTo(api, 800);
    select(["r1", "id"], ["r800", "id"]);
    await press();
    expect(results[0]).toMatchObject({ outcome: "failed", error: { kind: "network" } });
    expect(said.at(-1)).toBe("The rows could not be read. Nothing was copied.");
    act_ = () => void api.setSort([{ field: "payee", direction: "desc" }]);
    await press();
    expect(results[1]!.outcome).toBe("aborted");
    expect(written).toEqual([]);
  });

  it("says that rows are newer than the screen while live changes wait", async () => {
    const { api, inner, select, press, results } = await mount({
      rows: rowsOf(1_000),
      grid: { live: deferredLive() },
      tweak: (adapter) => remote(adapter),
    });
    await scrollTo(api, 800);
    const patches: LivePatch<Row>[] = [];
    await act(async () => {
      inner.setData(rowsOf(1_000).map((row, i) => (i === 400 ? { ...row, payee: "New" } : row)));
      await settleReal();
    });
    void patches;
    select(["r1", "payee"], ["r800", "payee"]);
    await press();
    expect(results[0]).toMatchObject({ outcome: "copied", newerThanScreen: true });
    select(["r799", "payee"], ["r800", "payee"]);
    await press();
    expect(results[1]!.newerThanScreen).toBeUndefined();
  });
});
