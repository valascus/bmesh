// @vitest-environment happy-dom
/**
 * P3 review finding 14: rows that keep their id but come back with other values are repainted, on
 * every path that lands a block over rows on screen, and only the cells that changed are.
 */
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import {
  Sel,
  createGrid,
  scopedSelection,
  gridError,
  InMemoryAdapter,
  type Adapter,
  type ColumnOverlay,
  type GridApi,
  type PatchObserver,
} from "@bmesh/core";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { BMesh } from "./bmesh";
import { prng, Server, type Item } from "../../../core/src/fetch/soak.harness";
import { domProblems, mountView, stubLayout, type View, type ViewConfig } from "./soak.harness";

interface Row {
  id: string;
  name: string;
  status: string;
  tags: { readonly since: Date; readonly list: readonly string[] };
}
const FIELDS = ["id", "name", "status", "tags"] as const;

afterEach(cleanup);
const settle = (): Promise<void> =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 150));
  });
const rowsOf = (tag: string, changed?: readonly string[]): Row[] =>
  Array.from({ length: 5 }, (_, i) => {
    const suffix = changed === undefined || changed.includes(`r${i}`) ? tag : "old";
    return {
      id: `r${i}`,
      name: `name ${suffix} ${i}`,
      status: `status ${suffix} ${i}`,
      tags: { since: new Date(0), list: ["a"] },
    };
  });

const setup = async () => {
  const server = { rows: rowsOf("old"), fail: false };
  let observer: PatchObserver<Row> | undefined;
  const memory = () =>
    new InMemoryAdapter<Row>({
      rows: server.rows,
      columns: [
        { id: "name", field: "name", type: "string" },
        { id: "status", field: "status", type: "string" },
      ],
      getRowId: (r) => r.id,
    });
  const shape = memory();
  const adapter: Adapter<Row> = {
    capabilities: shape.capabilities,
    columns: shape.columns,
    async getRows(query) {
      await Promise.resolve();
      if (server.fail) return { ok: false, error: gridError("network", "down") };
      return memory().getRows(query);
    },
    subscribe(next) {
      observer = next;
      return () => {};
    },
  };
  const rendered: string[] = [];
  const status = {
    id: "status",
    renderCell: ({ row }: { row: Row }) => {
      rendered.push(row.id);
      return <b>{row.status}</b>;
    },
  } as unknown as ColumnOverlay<Row>;
  const api: GridApi<Row> = createGrid<Row>({
    selection: scopedSelection(),
    adapter,
    getRowId: (r) => r.id,
    columns: [status],
  });
  const { container } = render(<BMesh api={api} />);
  await settle();
  await settle();
  const notified: string[] = [];
  for (const { id } of server.rows) {
    for (const field of FIELDS) api.subscribeCell(id, field, () => notified.push(`${id}.${field}`));
    api.subscribeRow(id, () => notified.push(id));
  }
  const cell = (id: string, column: string): HTMLElement => {
    const found = container.querySelector<HTMLElement>(
      `[data-bmesh-row-id="${id}"] [data-bmesh-column-id="${column}"]`,
    );
    if (!found) throw new Error(`no cell ${id}.${column}`);
    return found;
  };
  /** The painted text of both columns: `name` is a default cell, `status` a custom one. */
  const painted = (): string[] =>
    server.rows.flatMap((r) => [
      cell(r.id, "name").textContent!,
      cell(r.id, "status").textContent!,
    ]);
  const expected = (): string[] => server.rows.flatMap((r) => [r.name, r.status]);
  rendered.length = 0;
  notified.length = 0;
  return {
    api,
    server,
    rendered,
    notified,
    cell,
    painted,
    expected,
    emit: (patches: Parameters<NonNullable<PatchObserver<Row>["onPatches"]>>[0]) =>
      observer!.onPatches!(patches),
  };
};
type Setup = Awaited<ReturnType<typeof setup>>;

const paths: Record<string, (t: Setup) => Promise<void> | void> = {
  "refresh()": (t) => void t.api.refresh(),
  "refresh({ mode: 'reset' })": (t) => void t.api.refresh({ mode: "reset" }),
  "invalidate()": (t) => void t.api.invalidate(),
  "retry() after a failed refresh": async (t) => {
    t.server.fail = true;
    act(() => void t.api.refresh());
    await settle();
    t.server.fail = false;
    act(() => void t.api.retry());
  },
  "a sort that keeps the order": (t) => void t.api.setSort([{ field: "name", direction: "asc" }]),
  "the refetch after a live insert": (t) => {
    const row: Row = { ...rowsOf("new")[0]!, id: "z" };
    t.server.rows = [...t.server.rows, row];
    t.emit([{ kind: "row-insert", rowId: "z", row, index: 5 }]);
  },
  "the refetch after a live move": (t) => {
    const [first, second, ...rest] = t.server.rows;
    t.server.rows = [second!, first!, ...rest];
    t.emit([{ kind: "row-move", rowId: first!.id, fromIndex: 0, toIndex: 1 }]);
  },
};

describe("flat rows with unchanged ids", () => {
  it.each(Object.keys(paths))("%s repaints default and custom cells", async (name) => {
    const t = await setup();
    expect(t.painted()).toEqual(t.expected());
    t.server.rows = rowsOf("new");
    await act(async () => paths[name]!(t));
    await settle();
    await settle();
    expect(t.painted()).toEqual(t.expected());
    expect(t.notified).toContain("r2.name");
    expect(t.notified).toContain("r2");
  });

  it("refresh() notifies the changed cells only, and nothing for identical data", async () => {
    const t = await setup();
    t.server.rows = rowsOf("old"); // equal values, new objects
    act(() => void t.api.refresh());
    await settle();
    expect(t.notified).toEqual([]);
    expect(t.rendered).toEqual([]);

    t.server.rows = rowsOf("old").map((r) => (r.id === "r1" ? { ...r, name: "changed" } : r));
    act(() => void t.api.refresh());
    await settle();
    expect(t.cell("r1", "name").textContent).toBe("changed");
    expect(t.notified).toEqual(["r1.name", "r1"]);
    expect(new Set(t.rendered)).toEqual(new Set(["r1"]));
  });

  it("reset notifies nothing for identical data", async () => {
    const t = await setup();
    t.server.rows = rowsOf("old");
    act(() => void t.api.refresh({ mode: "reset" }));
    await settle();
    await settle();
    expect(t.notified).toEqual([]);
    expect(t.painted()).toEqual(t.expected());
  });

  it("a live value the server does not confirm is repainted", async () => {
    const t = await setup();
    const patch = { kind: "cell-update", rowId: "r1", field: "name" } as const;
    act(() => t.emit([{ ...patch, value: "live", previousValue: "name old 1" }]));
    await settle();
    expect(t.cell("r1", "name").textContent).toBe("live");
    act(() => void t.api.refresh({ mode: "reset" }));
    await settle();
    await settle();
    expect(t.cell("r1", "name").textContent).toBe("name old 1");
  });

  it("keeps the elements, focus, selection and highlights", async () => {
    const t = await setup();
    act(() => {
      t.api.setSelection(Sel.fromIds(["r1"]));
      t.api.highlight(["r1"], "flagged");
      t.api.focusCell("r1", "name");
    });
    await settle();
    const cell = t.cell("r1", "name");
    const row = cell.closest<HTMLElement>('[role="row"]')!;
    const attributes = (): string[] =>
      [row, cell].flatMap((el) => [...el.attributes].map((a) => `${a.name}=${a.value}`)).sort();
    const before = attributes();
    const active = document.activeElement;
    // r1 is unchanged; another row is not.
    t.server.rows = rowsOf("new", ["r3"]);
    act(() => void t.api.refresh());
    await settle();
    expect(t.painted()).toEqual(t.expected());
    expect(t.cell("r1", "name")).toBe(cell);
    expect(attributes()).toEqual(before);
    expect(document.activeElement).toBe(active);
    const snap = t.api.getSnapshot();
    expect(snap.focusedCell).toMatchObject({ rowId: "r1", columnId: "name" });
    expect([...snap.selection.include.keys()]).toEqual(["r1"]);
    expect(snap.highlights.get("r1")?.has("flagged")).toBe(true);
    expect(t.notified.filter((n) => n.startsWith("r1"))).toEqual([]);
  });
});

const config: ViewConfig = {
  pagination: "offset",
  groupBy: [],
  count: "exact",
  native: true,
  inline: false,
  shared: false,
  blockSize: 10,
  maxBlocks: 100,
  rows: 200,
  regions: 1,
  accounts: 1,
  faults: false,
  renderer: false,
};
const open = async (count: number, over: Partial<ViewConfig> = {}): Promise<View> => {
  const server = new Server(prng(1));
  server.rows = Array.from(
    { length: count },
    (_, i): Item => ({
      id: `r${i}`,
      region: "R0",
      account: "A0",
      desk: null,
      n: i,
      v: 0,
      pos: i,
    }),
  );
  return mountView({ ...config, ...over }, server);
};

describe("rows on screen while they load again (second review)", () => {
  let restoreLayout: (() => void) | undefined;
  beforeAll(() => {
    restoreLayout = stubLayout();
    // happy-dom does not parse escaped attribute selectors.
    vi.stubGlobal("CSS", { escape: (value: string) => value });
  });
  afterAll(() => {
    vi.unstubAllGlobals();
    restoreLayout?.();
  });

  for (const renderer of [false, true]) {
    for (const how of ["invalidate", "reset"] as const) {
      const cells = renderer ? "with a custom renderer" : "text only";
      it(`T-RN-13 ${cells}: columns changed during a ${how} are not left blank`, async () => {
        const view = await open(200, { renderer });
        act(() => {
          if (how === "invalidate") view.api.invalidate("server push");
          else view.api.refresh({ mode: "reset" });
        });
        act(() => void view.api.setColumnPinning("n", "start"));
        await view.rest();
        expect(domProblems(view)).toEqual([]);
      });
    }
  }

  it("T-RN-13 a locale change during an invalidate does not blank the rows on screen", async () => {
    const view = await open(200);
    act(() => void view.api.invalidate("server push"));
    act(() => void view.api.setLocale("pt-PT"));
    await view.rest();
    expect(domProblems(view)).toEqual([]);
  });

  it("T-RN-13 columns that scroll into view during an invalidate are not left blank", async () => {
    const view = await open(200);
    act(() => {
      for (const id of ["region", "account", "n", "v"]) view.api.setColumnWidth(id, 2000);
    });
    await view.rest();
    act(() => void view.api.invalidate("server push"));
    const scroller = view.container.querySelector<HTMLElement>(".bmesh-viewport")!;
    act(() => {
      scroller.scrollLeft = 6100;
      fireEvent.scroll(scroller);
      view.api.setViewport({ scrollLeft: 6100 });
    });
    await view.rest();
    const cells = [
      ...view.container.querySelectorAll('[data-bmesh-row-id] [data-bmesh-column-id="v"]'),
    ].filter((c) => c.closest(".bmesh-fit-probe") === null);
    expect(cells.length).toBeGreaterThan(0);
    expect(new Set(cells.map((c) => c.textContent))).toEqual(new Set(["0"]));
  });
});
