/** `useCellEditing` without an `api`: the grid of `useGridApi({ editing })` connects itself (T-ED-40 on). */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Activity, StrictMode, useState, type ReactElement } from "react";
import {
  evaluateFilter,
  gridError,
  ok,
  type Adapter,
  type ColumnDef,
  type GridApi,
  type Query,
} from "@bmesh/core";
import {
  BMesh,
  defineColumns,
  useGridApi,
  useLocalRows,
  type UseGridApiOptions,
} from "@bmesh/react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { CellCommitRequest, EditSession } from "../cell/cell-session";
import { createEditChannel } from "../cell/edit-channel";
import { itemAdapter, itemColumns, makeItems, type Item } from "../cell/cell.harness";
import { createDraftStore } from "../draft-store";
import { CellEditing } from "./cell-editing";
import { DraftBand } from "./draft-band";
import type { GridCellEditing } from "./grid-editing";
import { useCellEditing } from "./use-cell-editing";
import { useDraftSession } from "./use-draft-session";
import { internalOf } from "../internal-api";

const consoleError = vi.spyOn(console, "error");
const consoleWarn = vi.spyOn(console, "warn");
afterEach(() => {
  cleanup();
  consoleError.mockReset();
  consoleWarn.mockReset();
});
beforeAll(() => {
  // happy-dom does not parse escaped attribute selectors.
  vi.stubGlobal("CSS", { escape: (value: string) => value });
});
afterAll(() => vi.unstubAllGlobals());

const settle = (): Promise<void> =>
  act(async () => {
    for (let i = 0; i < 4; i += 1) {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
    }
  });
const eventually = (check: () => void): Promise<void> =>
  vi.waitFor(
    async () => {
      await settle();
      check();
    },
    { timeout: 10_000 },
  );

interface Save {
  readonly request: CellCommitRequest<Item>;
  /** The server has the value from here on. */
  store(): Item;
  answer(row?: Item): Promise<void>;
  refuse(): Promise<void>;
  /** The connection broke: the server may have the value or not. */
  lose(): Promise<void>;
}
/** A server without live patches. Rows are answered at once, saves by hand. */
const makeServer = (names = "Item") => {
  const state = {
    /** Nobody answers a read of one row. */
    isHanging: false,
    rows: makeItems(4).map((row): Item => ({ ...row, name: `${names} ${row.id}` })),
  };
  const reads: Query<Item>[] = [];
  let observers = 0;
  const saves: Save[] = [];
  const makeAdapter = (columns: readonly ColumnDef<Item>[] = itemColumns): Adapter<Item> => {
    const adapter = itemAdapter(
      (query) => {
        reads.push(query);
        if (state.isHanging && query.filter?.kind === "id-in") return new Promise(() => {});
        const found = state.rows.filter((row) =>
          evaluateFilter(query.filter, row, {
            columns: itemColumns,
            capabilities: adapter.capabilities,
            getRowId: ({ id }) => id,
          }),
        );
        return Promise.resolve(ok({ kind: "flat", rows: found, totalCount: found.length }));
      },
      columns,
      () => {
        observers += 1;
        return () => void (observers -= 1);
      },
    );
    return adapter;
  };
  const onCellEdit = (request: CellCommitRequest<Item>): Promise<Item | void> =>
    new Promise((resolve, reject) => {
      saves.push({
        request,
        store() {
          const { rowId, field, value } = request;
          state.rows = state.rows.map((row) =>
            row.id === rowId ? ({ ...row, [field!]: value } as Item) : row,
          );
          return state.rows.find(({ id }) => id === rowId)!;
        },
        answer: (row) => act(async () => resolve(row)),
        lose: () => act(async () => reject(new Error("offline"))),
        refuse: () => act(async () => reject(gridError("validation", "The period is closed"))),
      });
    });
  return { state, reads, saves, makeAdapter, onCellEdit, observers: () => observers };
};
type Server = ReturnType<typeof makeServer>;

const getRowId = ({ id }: Item): string => id;
const byLabel = (label: string): HTMLElement => screen.getByRole("grid", { name: label });
const cell = (rowId: string, columnId = "amount", within: ParentNode = document): HTMLElement =>
  within.querySelector<HTMLElement>(
    `[data-bmesh-row-id="${rowId}"] [data-bmesh-column-id="${columnId}"]`,
  )!;
const input = (): HTMLInputElement | null =>
  document.querySelector<HTMLInputElement>(".bmesh-edit-host .bmesh-edit-input");
const notice = (): string | undefined =>
  document.querySelector(".bmesh-edit-notice")?.textContent ?? undefined;
const type = (rowId: string, text: string, within?: ParentNode): void => {
  fireEvent.dblClick(cell(rowId, "amount", within));
  fireEvent.input(input()!, { target: { value: text } });
};
const save = async (rowId: string, text: string, within?: ParentNode): Promise<void> => {
  type(rowId, text, within);
  await act(async () => void fireEvent.keyDown(input()!, { key: "Enter" }));
};

interface Seen {
  api: GridApi<Item>;
  editing: GridCellEditing<Item>;
}
const size = (api: GridApi<Item>): void =>
  act(() => void api.setViewport({ containerHeight: 400, containerWidth: 900 }));

/** One grid as in the docs; `options` go to `useGridApi`. */
const Page = ({
  server,
  seen,
  label = "Items",
  saveTimeout = 30_000,
  ...options
}: {
  server: Server;
  seen: Partial<Seen>;
  label?: string;
  saveTimeout?: number | undefined;
} & Partial<UseGridApiOptions<Item>> &
  Pick<UseGridApiOptions<Item>, "adapter">): ReactElement => {
  const editing = useCellEditing<Item>({
    onCellEdit: server.onCellEdit,
    rowName: ({ id }) => id,
    saveTimeout,
  });
  const api = useGridApi<Item>({ getRowId, deferUntilSized: false, editing, ...options });
  Object.assign(seen, { api, editing });
  return <BMesh api={api} aria-label={label} overlay={<CellEditing<Item> session={editing} />} />;
};
const mountPage = async (
  wrap = (page: ReactElement): ReactElement => page,
  saveTimeout?: number,
) => {
  const server = makeServer();
  const seen = {} as Seen;
  const adapter = server.makeAdapter();
  const page = (options: Partial<UseGridApiOptions<Item>> = {}): ReactElement =>
    wrap(
      <Page server={server} seen={seen} adapter={adapter} saveTimeout={saveTimeout} {...options} />,
    );
  const view = render(page());
  size(seen.api);
  await eventually(() => expect(cell("r0")).not.toBeNull());
  return {
    server,
    seen,
    adapter,
    ...view,
    again: async (options: Partial<UseGridApiOptions<Item>>) => {
      const before = seen.api;
      view.rerender(page(options));
      if (seen.api !== before) size(seen.api);
      await eventually(() => expect(cell("r0")).not.toBeNull());
    },
  };
};

describe("one grid", () => {
  it("T-ED-40 edits and saves; the request has the field beside the column", async () => {
    const t = await mountPage();
    await save("r0", "5");
    const [first] = t.server.saves;
    expect(first!.request).toMatchObject({
      rowId: "r0",
      columnId: "amount",
      field: "amount",
      value: "5",
      token: expect.any(Number),
    });
    await first!.answer(first!.store());
    await eventually(() => expect(cell("r0").textContent).toContain("£5.00"));
    expect(t.seen.editing.getEditing()).toEqual([]);
    expect(consoleError).not.toHaveBeenCalled();
    expect(consoleWarn).not.toHaveBeenCalled();
  });

  it("T-ED-40 `field` is undefined for a column without one", async () => {
    const columns: ColumnDef<Item>[] = [
      ...itemColumns,
      {
        id: "both",
        type: "custom",
        header: "Both",
        editable: true,
        valueGetter: ({ name, amount }) => `${name} ${amount}`,
      },
    ];
    const server = makeServer();
    const seen = {} as Seen;
    const adapter = server.makeAdapter(columns);
    const App = (): ReactElement => {
      const editing = useCellEditing<Item>({
        onCellEdit: server.onCellEdit,
        editors: { both: { kind: "text" } },
      });
      const api = useGridApi<Item>({ adapter, getRowId, deferUntilSized: false, editing });
      Object.assign(seen, { api, editing });
      return <BMesh api={api} aria-label="Items" overlay={<CellEditing session={editing} />} />;
    };
    render(<App />);
    size(seen.api);
    await eventually(() => expect(cell("r0", "both")).not.toBeNull());
    fireEvent.dblClick(cell("r0", "both"));
    fireEvent.input(input()!, { target: { value: "x" } });
    await act(async () => void fireEvent.keyDown(input()!, { key: "Enter" }));
    const { request } = server.saves[0]!;
    expect(request.columnId).toBe("both");
    expect("field" in request).toBe(true);
    expect(request.field).toBeUndefined();
  });

  it("T-ED-41 asks for the same rows as a grid without editing, also after 50 renders", async () => {
    const counts: number[] = [];
    for (const isEditing of [true, false]) {
      const server = makeServer();
      const seen = {} as Seen;
      const adapter = server.makeAdapter();
      const page = (key: number): ReactElement => (
        <StrictMode>
          <Page
            server={server}
            seen={seen}
            adapter={adapter}
            label={`Items ${key % 2}`}
            {...(isEditing ? {} : { editing: undefined })}
          />
        </StrictMode>
      );
      const view = render(page(0));
      size(seen.api);
      const { api, editing } = seen;
      await eventually(() => expect(cell("r0")).not.toBeNull());
      for (let i = 1; i <= 50; i += 1) view.rerender(page(i));
      await settle();
      expect(seen.api).toBe(api);
      expect(seen.editing).toBe(editing);
      counts.push(server.reads.length);
      view.unmount();
      await settle();
      expect(server.observers()).toBe(0);
    }
    expect(counts[0]).toBe(counts[1]);
  });

  it("T-ED-41 StrictMode: one session, one save, nothing left behind", async () => {
    const t = await mountPage((page) => <StrictMode>{page}</StrictMode>);
    expect(t.server.observers()).toBe(1);
    await save("r0", "5");
    expect(t.server.saves).toHaveLength(1);
    await t.server.saves[0]!.answer(t.server.saves[0]!.store());
    await eventually(() => expect(cell("r0").textContent).toContain("£5.00"));
    t.unmount();
    await settle();
    expect(t.server.observers()).toBe(0);
  });

  it("T-ED-42 before the grid is there: an error, and nothing throws", () => {
    const seen = {} as Seen;
    const App = (): ReactElement => {
      seen.editing = useCellEditing<Item>({ onCellEdit: () => Promise.resolve() });
      return <p />;
    };
    render(<App />);
    const { editing } = seen;
    const begun = editing.beginEdit("r0");
    expect(begun.ok).toBe(false);
    if (!begun.ok) expect(begun.error).toMatchObject({ kind: "lifecycle" });
    editing.attach()();
    editing.cancel();
    editing.park();
    editing.dismiss("x");
    editing.setDraft(1);
    editing.setText("1");
    editing.subscribe(() => {})();
    editing.onEvent(() => {})();
    expect(editing.mode).toBe("cell");
    expect(editing.editTriggers).toEqual([]);
    expect(editing.discard("r0", "amount")).toBe(false);
    expect(editing.isDirty("r0")).toBe(false);
    expect(editing.getEditing()).toEqual([]);
    expect(editing.getDraft()).toBeUndefined();
    expect(editing.getMarkedText("r0", "amount")).toBeUndefined();
    expect(editing.getView()).toBe(editing.getView());
    expect(editing.getView()).toEqual({ editor: undefined, marks: [], hidden: [] });
    editing.destroy();
  });

  it("T-ED-42 the methods and the listeners are those of the grid once it is there", async () => {
    const t = await mountPage();
    const { editing } = t.seen;
    const told = vi.fn();
    const said: string[] = [];
    editing.subscribe(told);
    editing.onEvent((event) => {
      if (event.kind === "announce") said.push(event.message);
    });
    act(() => expect(editing.beginEdit("r1", { columnId: "amount" }).ok).toBe(true));
    act(() => editing.setText("7"));
    expect(editing.getDraft()).toBe("7");
    expect(editing.isDirty("r1")).toBe(true);
    await act(async () => expect(await editing.commit()).toBe(true));
    expect(editing.getMarkedText("r1", "amount")).toBe("£7.00");
    expect(told).toHaveBeenCalled();
    expect(said).toContain("Saving");
    const { saves } = t.server;
    act(() => editing.destroy());
    expect(saves[0]!.request.signal.aborted).toBe(true);
  });

  it("T-ED-43 `<CellEditing>` in a grid without its `editing` says so and draws nothing", async () => {
    consoleError.mockImplementation(() => undefined);
    const server = makeServer();
    const seen = {} as Seen;
    const adapter = server.makeAdapter();
    render(<Page server={server} seen={seen} adapter={adapter} editing={undefined} />);
    size(seen.api);
    await eventually(() => expect(cell("r0")).not.toBeNull());
    fireEvent.dblClick(cell("r0"));
    expect(input()).toBeNull();
    expect(consoleError.mock.calls.map(String)).toEqual([
      expect.stringContaining("useGridApi({ editing })"),
    ]);
  });

  it("T-ED-43 another `editing` later is not taken, and development says so", async () => {
    consoleWarn.mockImplementation(() => undefined);
    const t = await mountPage();
    await t.again({ editing: undefined });
    expect(consoleWarn.mock.calls.map(String)).toEqual([
      expect.stringContaining("editing is read once per gridKey"),
    ]);
    await save("r0", "5");
    expect(t.server.saves).toHaveLength(1);
  });
});

describe("another adapter, another grid", () => {
  it("T-ED-44 a swap of adapter and columns during a save: the row is read again", async () => {
    const t = await mountPage();
    const { api } = t.seen;
    await save("r0", "5");
    // The new adapter reads the row before the server has the value.
    await t.again({
      adapter: t.server.makeAdapter(itemColumns.filter(({ id }) => id !== "due")),
      columns: [{ id: "amount", header: "Sum" }],
    });
    expect(t.seen.api).toBe(api);
    expect(cell("r0").textContent).toContain("£1.00");
    expect(notice()).toContain("r0");
    const [first] = t.server.saves;
    await first!.answer(first!.store());
    await eventually(() => expect(cell("r0").textContent).toContain("£5.00"));
    expect(notice()).toBeUndefined();
    // And the new adapter is connected.
    await save("r1", "8");
    expect(t.server.saves).toHaveLength(2);
  });

  it("T-ED-44 `api.setAdapter` of the app connects its adapter too", async () => {
    const t = await mountPage();
    act(() => expect(t.seen.api.setAdapter(t.server.makeAdapter()).ok).toBe(true));
    await eventually(() => expect(cell("r1")).not.toBeNull());
    await save("r1", "8");
    await t.server.saves[0]!.answer(t.server.saves[0]!.store());
    await eventually(() => expect(cell("r1").textContent).toContain("£8.00"));
  });

  it("T-ED-45 a new gridKey during a save: the new grid shows what was stored", async () => {
    const t = await mountPage();
    const { api, editing } = t.seen;
    await save("r0", "5");
    await t.again({ gridKey: "two" });
    expect(t.seen.api).not.toBe(api);
    expect(t.seen.editing).toBe(editing);
    expect(cell("r0").textContent).toContain("£1.00"); // read before the server had it
    expect(notice()).toContain("£5.00");
    const [first] = t.server.saves;
    expect(first!.request.signal.aborted).toBe(false);
    await first!.answer(first!.store());
    await eventually(() => expect(cell("r0").textContent).toContain("£5.00"));
    expect(notice()).toBeUndefined();
    expect(editing.getEditing()).toEqual([]);
    // A server that drops an old token takes the first save of the new grid.
    await save("r0", "6");
    expect(t.server.saves[1]!.request.token).toBeGreaterThan(first!.request.token);
  });

  it("T-ED-45 a save that is refused after a new gridKey is told, and what was typed is listed", async () => {
    const t = await mountPage();
    const { editing } = t.seen;
    await save("r0", "5");
    type("r1", "77");
    await t.again({ gridKey: "two" });
    expect(t.server.saves).toHaveLength(1); // the open text is not sent
    await t.server.saves[0]!.refuse();
    expect(notice()).toContain("The period is closed");
    expect(notice()).toContain("77");
    for (const { id } of editing.getView().hidden) act(() => editing.dismiss(id));
    await settle();
    expect(notice()).toBeUndefined();
    expect(cell("r0").textContent).toContain("£1.00");
  });

  it("T-ED-45 a save that was given up before the new gridKey, and is stored after all", async () => {
    const t = await mountPage(undefined, 30);
    await save("r0", "5");
    await eventually(() => expect(t.seen.editing.getEditing()).toMatchObject([{ phase: "error" }]));
    await t.again({ gridKey: "two" });
    expect(notice()).toContain("£5.00");
    // The user drops it: the server does not have it yet, and says so when it is asked.
    const [entry] = t.seen.editing.getView().hidden;
    act(() => t.seen.editing.dismiss(entry!.id));
    await eventually(() => expect(t.seen.editing.getEditing()).toEqual([]));
    expect(cell("r0").textContent).toContain("£1.00");
    const [first] = t.server.saves;
    await first!.answer(first!.store());
    await eventually(() => expect(cell("r0").textContent).toContain("£5.00"));
    expect(t.seen.editing.getEditing()).toEqual([]);
  });

  it("T-ED-45 two new grids in a row during one save, and `destroy` aborts it", async () => {
    const t = await mountPage();
    await save("r0", "5");
    await t.again({ gridKey: "two" });
    await t.again({ gridKey: "three" });
    const [first] = t.server.saves;
    await first!.answer(first!.store());
    await eventually(() => expect(cell("r0").textContent).toContain("£5.00"));
    await save("r1", "6");
    await t.again({ gridKey: "four" });
    act(() => t.seen.editing.destroy());
    expect(t.server.saves[1]!.request.signal.aborted).toBe(true);
  });

  it("T-ED-46 `<Activity>` hides the grid with a text and a save, and shows it again", async () => {
    let mode: "visible" | "hidden" = "visible";
    const t = await mountPage((page) => (
      <StrictMode>
        <Activity mode={mode}>{page}</Activity>
      </StrictMode>
    ));
    const { api, editing } = t.seen;
    await save("r0", "5");
    type("r1", "77");
    mode = "hidden";
    t.rerender(
      <StrictMode>
        <Activity mode={mode}>
          <Page server={t.server} seen={t.seen} adapter={t.adapter} />
        </Activity>
      </StrictMode>,
    );
    await settle();
    expect(api.status).toBe("destroyed");
    expect(editing.isDirty("r1")).toBe(true); // still known, for a warning before the user leaves
    mode = "visible";
    t.rerender(
      <StrictMode>
        <Activity mode={mode}>
          <Page server={t.server} seen={t.seen} adapter={t.adapter} />
        </Activity>
      </StrictMode>,
    );
    await settle();
    expect(t.seen.api).not.toBe(api);
    expect(t.seen.editing).toBe(editing);
    size(t.seen.api);
    await eventually(() => expect(cell("r0")).not.toBeNull());
    expect(notice()).toContain("77");
    const [first] = t.server.saves;
    await first!.answer(first!.store());
    await eventually(() => expect(cell("r0").textContent).toContain("£5.00"));
    expect(notice()).not.toContain("£5.00");
    await save("r2", "9");
    expect(t.server.saves).toHaveLength(2);
  });

  it("T-ED-47 the page is left during a save: it goes on, and nothing throws", async () => {
    const t = await mountPage();
    await save("r0", "5");
    t.unmount();
    await settle();
    const [first] = t.server.saves;
    expect(first!.request.signal.aborted).toBe(false);
    const { length } = t.server.reads;
    await first!.answer(first!.store());
    await settle();
    expect(t.server.reads).toHaveLength(length);
    expect(t.server.observers()).toBe(0);
    expect(consoleError).not.toHaveBeenCalled();
  });

  it("T-ED-47 a dialog that is closed during a save and opened again shows what was stored", async () => {
    const server = makeServer();
    const seen = {} as Seen;
    const adapter = server.makeAdapter();
    const Dialog = ({ editing }: { editing: GridCellEditing<Item> }): ReactElement => {
      seen.api = useGridApi<Item>({ adapter, getRowId, deferUntilSized: false, editing });
      return (
        <BMesh api={seen.api} aria-label="Items" overlay={<CellEditing session={editing} />} />
      );
    };
    const App = ({ isOpen }: { isOpen: boolean }): ReactElement => {
      const editing = useCellEditing<Item>({ onCellEdit: server.onCellEdit });
      seen.editing = editing;
      return <>{isOpen ? <Dialog editing={editing} /> : null}</>;
    };
    const view = render(<App isOpen />);
    size(seen.api);
    await eventually(() => expect(cell("r0")).not.toBeNull());
    await save("r0", "5");
    view.rerender(<App isOpen={false} />);
    await settle();
    expect(seen.editing.isDirty("r0")).toBe(true);
    expect(seen.editing.beginEdit("r0").ok).toBe(false);
    view.rerender(<App isOpen />);
    size(seen.api);
    await eventually(() => expect(cell("r0")).not.toBeNull());
    await server.saves[0]!.answer(server.saves[0]!.store());
    await eventually(() => expect(cell("r0").textContent).toContain("£5.00"));
    expect(seen.editing.isDirty("r0")).toBe(false);
  });
});

describe("which edits go over to a new grid", () => {
  it("T-ED-51 another adapter with the same `sourceId` is the same source", async () => {
    const t = await mountPage();
    const named = (sourceId: string) => ({ ...t.server.makeAdapter(), sourceId });
    await t.again({ adapter: named("ledger 1"), gridKey: "one" });
    type("r1", "77");
    await t.again({ adapter: named("ledger 1"), gridKey: "two" });
    expect(notice()).toContain("77");
    expect(t.seen.editing.isDirty("r1")).toBe(true);
  });

  it("T-ED-51 another source: nothing goes over, and development says what was left", async () => {
    consoleWarn.mockImplementation(() => undefined);
    const t = await mountPage();
    const { editing } = t.seen;
    await save("r0", "5");
    type("r1", "77");
    expect([editing.isDirty("r0"), editing.isDirty("r1")]).toEqual([true, true]); // to ask the user
    const other = { ...t.server.makeAdapter(), sourceId: "another ledger" };
    await t.again({ adapter: other, gridKey: "two" });
    expect([editing.isDirty("r0"), editing.isDirty("r1")]).toEqual([false, false]);
    const { length } = t.server.reads;
    await t.server.saves[0]!.refuse();
    await settle();
    expect(notice()).toBeUndefined();
    expect(editing.getView()).toEqual({ editor: undefined, marks: [], hidden: [] });
    expect(t.server.reads).toHaveLength(length);
    expect(consoleWarn.mock.calls.map(String)).toEqual([
      expect.stringContaining("1 edited cells were not saved"),
    ]);
    // Back on the first source: what was left is gone.
    await t.again({ adapter: t.adapter, gridKey: "three" });
    expect(editing.getEditing()).toEqual([]);
    expect(consoleWarn).toHaveBeenCalledTimes(1);
  });

  describe.each(["editing", "api and channel"])("in place, with %s", (form) => {
    /** A page whose grid stays, and gets the adapter of the next render. */
    const mountInPlace = async (first: string | undefined) => {
      const servers = { A: makeServer("A"), B: makeServer("B") };
      servers.B.state.rows = servers.B.state.rows.map((row) => ({ ...row, amount: "200.00" }));
      const channel = createEditChannel<Item>();
      const adapterOf = (of: "A" | "B", sourceId: string | undefined): Adapter<Item> => {
        const adapter = { ...servers[of].makeAdapter(), ...(sourceId ? { sourceId } : {}) };
        return form === "editing" ? adapter : channel.connect(adapter);
      };
      let api!: GridApi<Item>;
      let session!: EditSession<Item>;
      const options = { onCellEdit: servers.A.onCellEdit, rowName: ({ id }: Item) => id };
      const New = ({ adapter }: { adapter: Adapter<Item> }): ReactElement => {
        const editing = useCellEditing<Item>(options);
        api = useGridApi<Item>({ adapter, getRowId, deferUntilSized: false, editing });
        session = editing;
        return <BMesh api={api} aria-label="Items" overlay={<CellEditing session={editing} />} />;
      };
      const Old = ({ adapter }: { adapter: Adapter<Item> }): ReactElement => {
        api = useGridApi<Item>({ adapter, getRowId, deferUntilSized: false });
        session = useCellEditing<Item>({ ...options, api, channel });
        return <BMesh api={api} aria-label="Items" overlay={<CellEditing session={session} />} />;
      };
      const App = form === "editing" ? New : Old;
      const view = render(<App adapter={adapterOf("A", first)} />);
      size(api);
      await eventually(() => expect(cell("r0")).not.toBeNull());
      await save("r0", "5");
      type("r1", "77");
      const before = api;
      return {
        servers,
        session: () => session,
        goTo: async (of: "A" | "B", sourceId: string | undefined) => {
          view.rerender(<App adapter={adapterOf(of, sourceId)} />);
          await settle();
          await eventually(() => expect(cell("r0")).not.toBeNull());
          expect(api).toBe(before);
        },
      };
    };

    it("T-ED-55 another `sourceId`: nothing goes over, and development says how many stayed", async () => {
      consoleWarn.mockImplementation(() => undefined);
      const t = await mountInPlace("customer A");
      await t.goTo("B", "customer B");
      const nothing = { editor: undefined, marks: [], hidden: [] };
      expect(t.session().getView()).toEqual(nothing);
      expect(t.session().isDirty("r1")).toBe(false);
      t.servers.B.state.isHanging = true; // a value of A would stand there until this was answered
      const { length } = t.servers.B.reads;
      const [sent] = t.servers.A.saves;
      expect(sent!.request.signal.aborted).toBe(false);
      await sent!.answer(sent!.store());
      await settle();
      expect(t.session().getView()).toEqual(nothing);
      expect(cell("r0").textContent).toContain("£200.00");
      expect(t.servers.B.reads).toHaveLength(length);
      expect(consoleWarn.mock.calls.map(String)).toEqual([
        expect.stringContaining("1 edited cells were not saved"),
      ]);
      // The new rows can be edited, and only the new save counts.
      await save("r0", "201");
      expect(t.servers.A.saves[1]!.request).toMatchObject({ previous: "200.00", value: "201" });
    });

    it.each([
      ["none", undefined, undefined],
      ["only the new one", undefined, "ledger"],
      ["only the old one", "ledger", undefined],
      ["both the same", "ledger", "ledger"],
    ])("T-ED-55 a `sourceId` of %s: the edits stay, as ever", async (_, first, second) => {
      const t = await mountInPlace(first);
      await t.goTo("A", second);
      expect(notice()).toContain("77");
      expect(t.session().getEditing()).toHaveLength(2);
      const [sent] = t.servers.A.saves;
      await sent!.answer(sent!.store());
      await eventually(() => expect(cell("r0").textContent).toContain("£5.00"));
      expect(t.session().getEditing()).toMatchObject([{ rowId: "r1", phase: "draft" }]);
      expect(consoleWarn).not.toHaveBeenCalled();
    });
  });

  it("T-ED-51 a save that came along from the grid before stays behind with its data too", async () => {
    consoleWarn.mockImplementation(() => undefined);
    const t = await mountPage();
    const named = (sourceId: string) => ({ ...t.server.makeAdapter(), sourceId });
    const first = named("customer A");
    await t.again({ adapter: first, gridKey: "one" });
    await save("r0", "5");
    await t.again({ adapter: first, gridKey: "two" });
    expect(notice()).toContain("£5.00");
    await t.again({ adapter: named("customer B"), gridKey: "two" });
    expect(notice()).toBeUndefined();
    t.server.state.isHanging = true;
    await t.server.saves[0]!.answer();
    await settle();
    expect(t.seen.editing.getView()).toEqual({ editor: undefined, marks: [], hidden: [] });
  });

  it("T-ED-51 the source is that of the adapter that the grid had last", async () => {
    const t = await mountPage();
    const second = t.server.makeAdapter();
    await t.again({ adapter: second });
    type("r1", "77");
    await t.again({ adapter: second, gridKey: "two" });
    expect(notice()).toContain("77");
  });

  it("T-ED-52 two grids that overlap: what the first one had goes to the second one when it goes", async () => {
    consoleError.mockImplementation(() => undefined);
    const server = makeServer();
    const adapter = server.makeAdapter();
    let editing!: GridCellEditing<Item>;
    const apis: Record<string, GridApi<Item>> = {};
    const One = ({ name }: { name: string }): ReactElement => {
      const api = useGridApi<Item>({ adapter, getRowId, deferUntilSized: false, editing });
      apis[name] = api;
      return <BMesh api={api} aria-label={name} overlay={<CellEditing session={editing} />} />;
    };
    const App = ({ names }: { names: readonly string[] }): ReactElement => {
      editing = useCellEditing<Item>({ onCellEdit: server.onCellEdit, rowName: ({ id }) => id });
      return (
        <>
          {names.map((name) => (
            <One key={name} name={name} />
          ))}
        </>
      );
    };
    const page = (...names: string[]): ReactElement => (
      <StrictMode>
        <App names={names} />
      </StrictMode>
    );
    const view = render(page("a"));
    const show = async (...names: string[]): Promise<void> => {
      view.rerender(page(...names));
      const newest = names.at(-1)!;
      size(apis[newest]!);
      await eventually(() => expect(cell("r0", "amount", byLabel(newest))).not.toBeNull());
    };
    await show("a");
    await save("r0", "5");
    await show("a", "b"); // the old one fades out
    await show("b");
    expect(notice()).toContain("£5.00");
    await server.saves[0]!.refuse();
    expect(notice()).toContain("The period is closed");
    expect(editing.isDirty("r0")).toBe(true);
    for (const { id } of editing.getView().hidden) act(() => editing.dismiss(id));
    // And the move goes on after it.
    await save("r1", "6");
    await show("c");
    expect(notice()).toContain("£6.00");
    await server.saves[1]!.answer(server.saves[1]!.store());
    await eventually(() => expect(cell("r1").textContent).toContain("£6.00"));
    expect(editing.getEditing()).toEqual([]);
    expect(consoleError).toHaveBeenCalledTimes(1);
  });

  it("T-ED-52 a doubt of the first of two grids is looked after by the one that stays", async () => {
    consoleError.mockImplementation(() => undefined);
    const server = makeServer();
    const adapter = server.makeAdapter();
    const seen = {} as Seen;
    const Grid = ({ name, editing }: { name: string; editing: GridCellEditing<Item> }) => {
      const api = useGridApi<Item>({ adapter, getRowId, deferUntilSized: false, editing });
      Object.assign(seen, { api, editing });
      return <BMesh api={api} aria-label={name} overlay={<CellEditing session={editing} />} />;
    };
    const App = ({ names }: { names: readonly string[] }): ReactElement => {
      const editing = useCellEditing<Item>({ onCellEdit: server.onCellEdit });
      return (
        <>
          {names.map((name) => (
            <Grid key={name} name={name} editing={editing} />
          ))}
        </>
      );
    };
    const view = render(<App names={["a"]} />);
    size(seen.api);
    await eventually(() => expect(cell("r0", "amount", byLabel("a"))).not.toBeNull());
    await save("r0", "5", byLabel("a"));
    view.rerender(<App names={["a", "b"]} />);
    size(seen.api);
    await eventually(() => expect(cell("r0", "amount", byLabel("b"))).not.toBeNull());
    // Stored after the second grid read its rows, and the answer is lost.
    server.state.isHanging = true;
    server.saves[0]!.store();
    await server.saves[0]!.lose();
    fireEvent.keyDown(cell("r0", "amount", byLabel("a")), { key: "Escape" });
    expect(cell("r0", "amount", byLabel("b")).textContent).toContain("£1.00");
    server.state.isHanging = false;
    view.rerender(<App names={["b"]} />);
    await eventually(() => expect(cell("r0").textContent).toContain("£5.00"));
    expect(seen.editing.getEditing()).toEqual([]);
  });

  it("T-ED-53 the rows were deleted meanwhile: nothing stays marked, what was typed is listed", async () => {
    const t = await mountPage();
    await save("r0", "5");
    type("r1", "77");
    t.server.state.rows = t.server.state.rows.slice(2);
    t.rerender(<Page server={t.server} seen={t.seen} adapter={t.adapter} gridKey="two" />);
    size(t.seen.api);
    await eventually(() => expect(cell("r2")).not.toBeNull());
    await t.server.saves[0]!.answer();
    await settle();
    expect(t.seen.editing.getEditing()).toMatchObject([{ rowId: "r1", phase: "draft" }]);
    const [entry] = t.seen.editing.getView().hidden;
    act(() => t.seen.editing.dismiss(entry!.id));
    expect(t.seen.editing.getEditing()).toEqual([]);
    expect(cell("r0")).toBeNull();
  });

  it.each(["before", "after"])(
    "T-ED-53 the save gives the row another id, and the new grid read it %s that",
    async (when) => {
      const t = await mountPage();
      await save("r0", "5");
      const rename = (): void => {
        t.server.state.rows = t.server.state.rows.map((row) =>
          row.id === "r0" ? { ...row, id: "x0" } : row,
        );
      };
      if (when === "after") rename();
      t.rerender(<Page server={t.server} seen={t.seen} adapter={t.adapter} gridKey="two" />);
      size(t.seen.api);
      await eventually(() => expect(cell(when === "after" ? "x0" : "r0")).not.toBeNull());
      if (when === "before") rename();
      t.server.state.rows = t.server.state.rows.map((row) =>
        row.id === "x0" ? { ...row, amount: "5" } : row,
      );
      await t.server.saves[0]!.answer(t.server.state.rows[0]);
      await eventually(() => expect(cell("x0")?.textContent).toContain("£5.00"));
      expect(cell("r0")).toBeNull();
      expect(t.seen.editing.getEditing()).toEqual([]);
    },
  );

  it("T-ED-53 the saved row does not match the filter of the new grid: it has its value, and goes with a refresh", async () => {
    const t = await mountPage();
    await save("r0", "5");
    await t.again({ gridKey: "two" });
    const filter = { field: "amount", op: "eq", value: "1.00" } as const;
    act(() => void t.seen.api.setFilter({ kind: "predicate", predicate: filter } as never));
    await eventually(() => expect(cell("r1")).toBeNull());
    await t.server.saves[0]!.answer(t.server.saves[0]!.store());
    await eventually(() => expect(cell("r0").textContent).toContain("£5.00"));
    expect(t.seen.editing.getEditing()).toEqual([]);
    act(() => void t.seen.api.refresh());
    await eventually(() => expect(cell("r0")).toBeNull());
  });
});

describe("the session of an `api` of the app", () => {
  it("T-ED-54 a save that waited goes where the last options of its grid send it", async () => {
    const sent: string[] = [];
    const answers: (() => void)[] = [];
    const servers = { A: makeServer("A"), B: makeServer("B") };
    const connected = Object.fromEntries(
      Object.entries(servers).map(([name, server]) => {
        const channel = createEditChannel<Item>();
        return [name, { channel, adapter: channel.connect(server.makeAdapter()) }];
      }),
    );
    let api!: GridApi<Item>;
    const App = ({ of }: { of: string }): ReactElement => {
      const { channel, adapter } = connected[of]!;
      api = useGridApi<Item>({ adapter, getRowId, deferUntilSized: false, gridKey: of });
      const session = useCellEditing<Item>({
        api,
        channel,
        onCellEdit: ({ value }) =>
          new Promise((resolve) => {
            sent.push(`${of} ${String(value)}`);
            answers.push(resolve);
          }),
      });
      return <BMesh api={api} aria-label="Items" overlay={<CellEditing session={session} />} />;
    };
    const view = render(<App of="A" />);
    size(api);
    await eventually(() => expect(cell("r0")).not.toBeNull());
    await save("r0", "5");
    await save("r0", "6");
    view.rerender(<App of="B" />);
    await act(async () => answers[0]!());
    await settle();
    expect(sent).toEqual(["A 5", "A 6"]);
  });
});

describe("two grids with one `editing`", () => {
  it("T-ED-48 each edits its own rows, the methods do nothing, and development says so", async () => {
    consoleError.mockImplementation(() => undefined);
    consoleWarn.mockImplementation(() => undefined);
    const server = makeServer("Left");
    const other = makeServer("Right");
    const apis: Partial<Record<string, GridApi<Item>>> = {};
    let editing!: GridCellEditing<Item>;
    const adapters = { Left: server.makeAdapter(), Right: other.makeAdapter() };
    const One = ({ name }: { name: "Left" | "Right" }): ReactElement => {
      const api = useGridApi<Item>({
        adapter: adapters[name],
        getRowId,
        deferUntilSized: false,
        editing,
      });
      apis[name] = api;
      return <BMesh api={api} aria-label={name} overlay={<CellEditing session={editing} />} />;
    };
    const App = ({ names }: { names: readonly ("Left" | "Right")[] }): ReactElement => {
      editing = useCellEditing<Item>({ onCellEdit: server.onCellEdit });
      return (
        <>
          {names.map((name) => (
            <One key={name} name={name} />
          ))}
        </>
      );
    };
    const view = render(
      <StrictMode>
        <App names={["Left", "Right"]} />
      </StrictMode>,
    );
    size(apis.Left!);
    size(apis.Right!);
    await eventually(() => {
      expect(cell("r0", "amount", byLabel("Left"))).not.toBeNull();
      expect(cell("r0", "amount", byLabel("Right"))).not.toBeNull();
    });
    expect(consoleError.mock.calls.map(String)).toEqual([
      expect.stringContaining("Two grids have the same `editing`"),
    ]);
    await save("r0", "5", byLabel("Left"));
    await save("r0", "6", byLabel("Right"));
    expect(server.saves.map(({ request }) => [request.row.name, request.value])).toEqual([
      ["Left r0", "5"],
      ["Right r0", "6"],
    ]);
    const [one, two] = server.saves.map(({ request }) => request.token);
    expect(two).toBeGreaterThan(one!);
    expect(editing.isDirty("r0")).toBe(true);
    expect(editing.getEditing()).toHaveLength(2);
    const begun = editing.beginEdit("r1");
    expect(begun.ok).toBe(false);
    await expect(editing.commit()).resolves.toBe(false);

    await server.saves[0]!.answer();
    await eventually(() =>
      expect(cell("r0", "amount", byLabel("Left")).textContent).toContain("£5.00"),
    );
    expect(cell("r0", "amount", byLabel("Right")).textContent).toContain("£6.00");
    await server.saves[1]!.refuse();
    // One of them goes with a failed save: the other one takes nothing over.
    view.rerender(
      <StrictMode>
        <App names={["Left"]} />
      </StrictMode>,
    );
    await settle();
    expect(editing.getEditing()).toEqual([]);
    expect(notice()).toBeUndefined();
    expect(consoleWarn.mock.calls.map(String)).toEqual([
      expect.stringContaining("1 edited cells were not saved"),
    ]);
    act(() => expect(editing.beginEdit("r1", { columnId: "amount" }).ok).toBe(true));
  });
});

describe("beside other parts", () => {
  it("T-ED-49 new items and cells on one grid", async () => {
    const server = makeServer();
    const seen = {} as Seen;
    const adapter = server.makeAdapter();
    const source = createDraftStore<Item>({ empty: () => ({ ...makeItems(1)[0]!, id: "" }) });
    let add = (): unknown => undefined;
    const App = (): ReactElement => {
      const editing = useCellEditing<Item>({ onCellEdit: server.onCellEdit });
      const api = useGridApi<Item>({ adapter, getRowId, deferUntilSized: false, editing });
      const items = useDraftSession<Item>({
        api,
        source,
        onCreate: () => Promise.resolve({ created: [], errors: [] }),
      });
      seen.api = api;
      add = () => items.addDraft();
      const overlay = (
        <>
          <CellEditing session={editing} />
          <DraftBand session={items} />
        </>
      );
      return <BMesh api={api} aria-label="Items" overlay={overlay} />;
    };
    render(<App />);
    size(seen.api);
    await eventually(() => expect(cell("r0")).not.toBeNull());
    act(() => void add());
    await settle();
    expect(source.list()).toHaveLength(1);
    await save("r0", "5");
    expect(server.saves).toHaveLength(1);
  });

  it("T-ED-49 local rows of the app: a saved edit stays after a refresh, in its group", async () => {
    const columns = defineColumns<Item>([
      { field: "name", type: "string" },
      { field: "status", type: "string", editable: true },
    ]);
    const seen = {} as Seen;
    const App = (): ReactElement => {
      const [rows, setRows] = useState(() => makeItems(4));
      const adapter = useLocalRows({ rows, columns, getRowId });
      const editing = useCellEditing<Item>({
        onCellEdit: async ({ rowId, field, value }) => {
          if (field !== "status") throw new Error("Only the status can be edited");
          setRows((all) =>
            all.map((row) => (row.id === rowId ? ({ ...row, [field]: value } as Item) : row)),
          );
        },
      });
      return <Grid adapter={adapter} editing={editing} />;
    };
    const Grid = ({
      adapter,
      editing,
    }: {
      adapter: Adapter<Item>;
      editing: GridCellEditing<Item>;
    }) => {
      const api = useGridApi<Item>({
        adapter,
        getRowId,
        editing,
        columns,
        deferUntilSized: false,
        initialState: { groupBy: [{ field: "status" }] },
      });
      Object.assign(seen, { api, editing });
      return <BMesh api={api} aria-label="Items" overlay={<CellEditing session={editing} />} />;
    };
    render(<App />);
    size(seen.api);
    /** The groups and the rows in them, from top to bottom. */
    const list = (): string[] => {
      const rows = internalOf(seen.api)._displayRows();
      return Array.from({ length: rows.size() }, (_, at) => {
        const row = rows.rowAt(at);
        return row?.kind === "data" ? row.rowId : row?.kind === "group" ? "group" : "?";
      });
    };
    act(() => void seen.api.expandAllGroups());
    await eventually(() => expect(list()).toEqual(["group", "r0", "r1", "r2", "r3"]));
    fireEvent.dblClick(cell("r0", "status"));
    fireEvent.input(input()!, { target: { value: "matched" } });
    await act(async () => void fireEvent.keyDown(input()!, { key: "Enter" }));
    const inPlace = (): void => {
      act(() => void seen.api.expandAllGroups());
      const text = list().join(" ");
      expect(["group r0 group r1 r2 r3", "group r1 r2 r3 group r0"]).toContain(text);
    };
    await eventually(inPlace);
    act(() => void seen.api.refresh());
    await eventually(inPlace);
    expect(seen.api.getRow("r0")?.status).toBe("matched");
    expect(seen.editing.getEditing()).toEqual([]);
  });
});
