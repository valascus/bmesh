/** Review of item 10: one `editing` that outlives its grid, and what the next grid gets of the last one. */
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { useState, type ReactElement } from "react";
import { evaluateFilter, ok, type Adapter, type GridApi, type Query } from "@bmesh/core";
import { BMesh, defineColumns, useGridApi, useLocalRows } from "@bmesh/react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { CellCommitRequest } from "../cell/cell-session";
import { itemAdapter, itemColumns, makeItems, type Item } from "../cell/cell.harness";
import { CellEditing } from "./cell-editing";
import type { GridCellEditing } from "./grid-editing";
import { useCellEditing } from "./use-cell-editing";

const consoleError = vi.spyOn(console, "error");
const consoleWarn = vi.spyOn(console, "warn");
afterEach(() => {
  cleanup();
  consoleError.mockReset();
  consoleWarn.mockReset();
});
beforeAll(() => {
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
    { timeout: 5_000 },
  );

const getRowId = ({ id }: Item): string => id;
const cell = (rowId: string, columnId = "amount"): HTMLElement =>
  document.querySelector<HTMLElement>(
    `[data-bmesh-row-id="${rowId}"] [data-bmesh-column-id="${columnId}"]`,
  )!;
const input = (): HTMLInputElement | null =>
  document.querySelector<HTMLInputElement>(".bmesh-edit-host .bmesh-edit-input");
const type = (rowId: string, text: string): void => {
  fireEvent.dblClick(cell(rowId));
  fireEvent.input(input()!, { target: { value: text } });
};
const save = async (rowId: string, text: string): Promise<void> => {
  type(rowId, text);
  await act(async () => void fireEvent.keyDown(input()!, { key: "Enter" }));
};
const size = (api: GridApi<Item>): void =>
  act(() => void api.setViewport({ containerHeight: 400, containerWidth: 900 }));

/** The invoices of one customer. Each customer has an invoice r0, r1, ... */
const makeCustomer = (name: string, amount: string) => {
  const rows = makeItems(3).map((row): Item => ({ ...row, name: `${name} ${row.id}`, amount }));
  const reads: Query<Item>[] = [];
  const gate = { isClosed: false };
  const adapter: Adapter<Item> = itemAdapter((query) => {
    reads.push(query);
    if (gate.isClosed) return new Promise(() => {});
    const found = rows.filter((row) =>
      evaluateFilter(query.filter, row, {
        columns: itemColumns,
        capabilities: adapter.capabilities,
        getRowId,
      }),
    );
    return Promise.resolve(ok({ kind: "flat", rows: found, totalCount: found.length }));
  });
  return { name, adapter, reads, gate };
};
type Customer = ReturnType<typeof makeCustomer>;

interface Sent {
  /** Whose server got it. */
  readonly to: string;
  readonly request: CellCommitRequest<Item>;
  answer(): Promise<void>;
}
interface Seen {
  api: GridApi<Item>;
  editing: GridCellEditing<Item>;
}
/** A page of one customer; `isOpen` is a dialog around the grid, as T-ED-47 has it. */
const makePage = (sent: Sent[], seen: Seen, validateCell?: () => Promise<string | undefined>) => {
  const Invoices = ({ of, editing }: { of: Customer; editing: GridCellEditing<Item> }) => {
    const api = useGridApi<Item>({
      adapter: of.adapter,
      getRowId,
      deferUntilSized: false,
      gridKey: of.name,
      editing,
    });
    Object.assign(seen, { api, editing });
    return (
      <BMesh api={api} aria-label="Invoices" overlay={<CellEditing<Item> session={editing} />} />
    );
  };
  return ({ of, isOpen = true }: { of: Customer; isOpen?: boolean }): ReactElement => {
    const editing = useCellEditing<Item>({
      onCellEdit: (request) =>
        new Promise((resolve) => {
          sent.push({
            to: of.name,
            request,
            answer: () => act(async () => resolve()),
          });
        }),
      ...(validateCell ? { validateCell } : {}),
    });
    return <>{isOpen ? <Invoices of={of} editing={editing} /> : null}</>;
  };
};
const listed = (): string => document.querySelector(".bmesh-edit-notice")?.textContent ?? "";

describe("R10-1 the next grid has other data, with the same row ids", () => {
  const mount = async () => {
    const a = makeCustomer("A", "1.00");
    const b = makeCustomer("B", "200.00");
    const sent: Sent[] = [];
    const seen = {} as Seen;
    const Page = makePage(sent, seen);
    const view = render(<Page of={a} />);
    size(seen.api);
    await eventually(() => expect(cell("r0").textContent).toContain("£1.00"));
    const goTo = async (of: Customer): Promise<void> => {
      view.rerender(<Page of={of} />);
      size(seen.api);
      await eventually(() => expect(cell("r0")).not.toBeNull());
    };
    return { a, b, sent, seen, goTo };
  };

  it("a save of customer A is answered while B is shown: B's invoice keeps its amount", async () => {
    const t = await mount();
    await save("r0", "5");
    await t.goTo(t.b);
    expect(cell("r0").textContent).toContain("£200.00");
    t.b.gate.isClosed = true; // B's server is slow
    await t.sent[0]!.answer();
    await settle();
    expect(cell("r0").textContent).toContain("£200.00");
    expect(cell("r0").textContent).not.toContain("£5.00");
  });

  it("nor does the editor on B's invoice start from the amount of A", async () => {
    const t = await mount();
    await save("r0", "5");
    await t.goTo(t.b);
    t.b.gate.isClosed = true;
    await t.sent[0]!.answer();
    await settle();
    fireEvent.dblClick(cell("r0"));
    fireEvent.input(input()!, { target: { value: "201" } });
    await act(async () => void fireEvent.keyDown(input()!, { key: "Enter" }));
    expect(t.sent[1]).toMatchObject({ to: "B", request: { value: "201", previous: "200.00" } });
  });
});

describe("R10-2 what waited in a grid that is closed goes where the user sent it", () => {
  it("a second save of the cell, sent when the first one is answered", async () => {
    const a = makeCustomer("A", "1.00");
    const b = makeCustomer("B", "200.00");
    const sent: Sent[] = [];
    const seen = {} as Seen;
    const Page = makePage(sent, seen);
    const view = render(<Page of={a} />);
    size(seen.api);
    await eventually(() => expect(cell("r0")).not.toBeNull());
    await save("r0", "5");
    await save("r0", "6"); // waits for the answer to the first one
    view.rerender(<Page of={a} isOpen={false} />);
    await settle();
    view.rerender(<Page of={b} isOpen={false} />);
    await sent[0]!.answer();
    await settle();
    expect(sent.filter(({ to }) => to === "B")).toEqual([]);
  });

  it("a value whose check ends after the dialog was closed", async () => {
    const a = makeCustomer("A", "1.00");
    const b = makeCustomer("B", "200.00");
    const sent: Sent[] = [];
    const seen = {} as Seen;
    let pass = (): void => {};
    const Page = makePage(
      sent,
      seen,
      () => new Promise((resolve) => (pass = () => resolve(undefined))),
    );
    const view = render(<Page of={a} />);
    size(seen.api);
    await eventually(() => expect(cell("r0")).not.toBeNull());
    type("r0", "5");
    await act(async () => void seen.editing.commit("blur")); // a press elsewhere
    view.rerender(<Page of={a} isOpen={false} />);
    await settle();
    view.rerender(<Page of={b} isOpen={false} />);
    await act(async () => pass());
    await settle();
    expect(sent.filter(({ to }) => to === "B")).toEqual([]);
  });
});

describe("R10-3 a warning before the user leaves the page", () => {
  it("what the next grid lists as not saved counts for `isDirty` and `getEditing`", async () => {
    const a = makeCustomer("A", "1.00");
    const sent: Sent[] = [];
    const seen = {} as Seen;
    const Page = makePage(sent, seen);
    const view = render(<Page of={a} />);
    size(seen.api);
    await eventually(() => expect(cell("r0")).not.toBeNull());
    await save("r0", "5");
    type("r1", "77");
    expect([seen.editing.isDirty("r0"), seen.editing.isDirty("r1")]).toEqual([true, true]);
    view.rerender(<Page of={{ ...a, name: "A, again" }} />);
    size(seen.api);
    await eventually(() => expect(listed()).toContain("77"));
    expect([seen.editing.isDirty("r0"), seen.editing.isDirty("r1")]).toEqual([true, true]);
  });
});

describe("R10 checked and right", () => {
  it("`<BMesh adapter editing>` edits and saves", async () => {
    const a = makeCustomer("A", "1.00");
    const sent: string[] = [];
    const App = (): ReactElement => {
      const editing = useCellEditing<Item>({
        onCellEdit: async ({ value }) => void sent.push(String(value)),
      });
      return (
        <BMesh<Item>
          adapter={a.adapter}
          getRowId={getRowId}
          deferUntilSized={false}
          initialViewport={{ containerHeight: 400, rowHeight: 32 }}
          editing={editing}
          aria-label="Invoices"
          overlay={<CellEditing<Item> session={editing} />}
        />
      );
    };
    render(<App />);
    await eventually(() => expect(cell("r0")).not.toBeNull());
    await save("r0", "5");
    await eventually(() => expect(cell("r0").textContent).toContain("£5.00"));
    expect(sent).toEqual(["5"]);
    expect(consoleError).not.toHaveBeenCalled();
  });

  it.each(["at once", "after the answer of a server"])(
    "local rows of the app, stored %s: one save, no flash of the old value",
    async (when) => {
      const columns = defineColumns<Item>([
        { field: "name", type: "string" },
        { field: "amount", type: "currency", currency: "GBP", editable: true },
      ]);
      const seen = {} as Seen;
      const sent: string[] = [];
      const App = (): ReactElement => {
        const [rows, setRows] = useState(() => makeItems(3));
        const adapter = useLocalRows({ rows, columns, getRowId });
        const editing = useCellEditing<Item>({
          onCellEdit: async ({ rowId, field, value }) => {
            sent.push(String(value));
            if (when !== "at once") await new Promise((resolve) => setTimeout(resolve, 30));
            const change = { [field!]: value } as Partial<Item>;
            setRows((all) => all.map((row) => (row.id === rowId ? { ...row, ...change } : row)));
          },
        });
        const api = useGridApi<Item>({
          adapter,
          getRowId,
          columns,
          deferUntilSized: false,
          editing,
        });
        Object.assign(seen, { api, editing });
        return (
          <BMesh
            api={api}
            aria-label="Invoices"
            overlay={<CellEditing<Item> session={editing} />}
          />
        );
      };
      render(<App />);
      size(seen.api);
      await eventually(() => expect(cell("r0")).not.toBeNull());
      type("r0", "5");
      const texts: string[] = [];
      const note = (): void => {
        const text = seen.editing.getMarkedText("r0", "amount") ?? cell("r0").textContent!;
        if (texts.at(-1) !== text) texts.push(text);
      };
      const watch = new MutationObserver(note);
      watch.observe(document.body, { subtree: true, childList: true, characterData: true });
      seen.editing.subscribe(note);
      await act(async () => void fireEvent.keyDown(input()!, { key: "Enter" }));
      await act(() => new Promise((resolve) => setTimeout(resolve, 80)));
      await settle();
      watch.disconnect();
      expect(sent).toEqual(["5"]);
      expect(seen.editing.getEditing()).toEqual([]);
      expect(cell("r0").textContent).toContain("£5.00");
      const first = texts.findIndex((text) => text.includes("£5.00"));
      expect(texts.slice(first).filter((text) => text.includes("£1.00"))).toEqual([]);
    },
  );

  // Changed after the review: nothing of one customer goes over to the next, also not into the list.
  it("what customer A typed is neither listed on B nor over B's cell, and is said once", async () => {
    consoleWarn.mockImplementation(() => undefined);
    const a = makeCustomer("A", "1.00");
    const b = makeCustomer("B", "200.00");
    const sent: Sent[] = [];
    const seen = {} as Seen;
    const Page = makePage(sent, seen);
    const view = render(<Page of={a} />);
    size(seen.api);
    await eventually(() => expect(cell("r0")).not.toBeNull());
    type("r0", "77");
    view.rerender(<Page of={b} />);
    size(seen.api);
    await eventually(() => expect(cell("r0")).not.toBeNull());
    expect(cell("r0").textContent).toContain("£200.00");
    expect(listed()).toBe("");
    expect(seen.editing.isDirty("r0")).toBe(false);
    expect(consoleWarn.mock.calls.map(String)).toEqual([
      expect.stringContaining("1 edited cells were not saved"),
    ]);
    expect(sent).toEqual([]);
  });
});
