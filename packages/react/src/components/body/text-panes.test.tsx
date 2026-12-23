// @vitest-environment happy-dom
/**
 * Plain text cells are cloned from a template by their row (row-cells.tsx); cells with an app
 * renderer are React's, and both share the main pane. A pinned pane with an app renderer is React's
 * alone. Text cells must look and behave the same either way, and a sort, which replaces the rows,
 * must not leak anything between them.
 */
import { StrictMode, useState } from "react";
import { createPortal } from "react-dom";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import {
  createGrid,
  InMemoryAdapter,
  scopedSelection,
  type ColumnOverlay,
  type GridApi,
} from "@bmesh/core";
import { afterEach, describe, expect, it } from "vitest";
import { BMesh } from "../bmesh";

interface Row {
  id: string;
  name: string;
  status: string;
  amount: number;
}

afterEach(cleanup);
const settle = (): Promise<void> =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 200));
  });

/** Text state created when the cell mounts: it shows which row the component was mounted for. */
const Sticky = ({ rowId }: { rowId: string }) => {
  const [mountedFor] = useState(rowId);
  return <i data-mounted-for={mountedFor}>{rowId}</i>;
};
const withRenderer = {
  id: "status",
  renderCell: ({ rowId }: { rowId: string }) => <Sticky rowId={rowId} />,
} as unknown as ColumnOverlay<Row>;

const setup = async (
  options: {
    renderer?: boolean;
    overlay?: ColumnOverlay<Row>;
    strict?: boolean;
    rows?: number;
  } = {},
) => {
  const overlay = options.overlay ?? (options.renderer ? withRenderer : undefined);
  const count = options.rows ?? 5;
  const adapter = new InMemoryAdapter<Row>({
    rows: Array.from({ length: count }, (_, i) => ({
      id: `r${i}`,
      name: `name ${i}`,
      status: `s${i}`,
      amount: i,
    })),
    columns: [
      { id: "name", field: "name", type: "string", width: 100, truncate: true },
      { id: "status", field: "status", type: "string", width: 90 },
      { id: "amount", field: "amount", type: "number", width: 80 },
    ],
    getRowId: (row) => row.id,
  });
  const api: GridApi<Row> = createGrid<Row>({
    adapter,
    getRowId: (row) => row.id,
    selection: scopedSelection(),
    ...(overlay ? { columns: [overlay] } : {}),
  });
  const grid = <BMesh api={api} />;
  const { container } = render(options.strict ? <StrictMode>{grid}</StrictMode> : grid);
  await settle();
  const rows = (): HTMLElement[] =>
    [...container.querySelectorAll<HTMLElement>(".bmesh-viewport [data-bmesh-row-id]")].sort(
      (a, b) => Number(a.getAttribute("aria-rowindex")) - Number(b.getAttribute("aria-rowindex")),
    );
  const cell = (rowId: string, columnId: string): HTMLElement =>
    container.querySelector<HTMLElement>(
      `[data-bmesh-row-id="${rowId}"] [data-bmesh-column-id="${columnId}"]`,
    )!;
  const columnsOf = (rowId: string): (string | null)[] =>
    [
      ...container.querySelectorAll(
        `[data-bmesh-row-id="${rowId}"] [data-bmesh-column-id][role="gridcell"]`,
      ),
    ].map((c) => `${c.getAttribute("aria-colindex")}:${c.getAttribute("data-bmesh-column-id")}`);
  const change = async (run: () => void): Promise<void> => {
    act(run);
    await settle();
  };
  return { api, container, rows, cell, columnsOf, change };
};

const byAmountDesc = [{ field: "amount", direction: "desc" }] as const;

describe("text panes", () => {
  it("clones cells with exactly the markup React renders", async () => {
    // Pinned next to an app renderer, the text cells are React's; pinned alone, they are cloned.
    const pin = (api: GridApi<Row>, ids: readonly string[]) => (): void => {
      for (const id of ids) void api.setColumnPinning(id, "start");
    };
    const cloned = await setup();
    await cloned.change(pin(cloned.api, ["name", "status", "amount"]));
    const clonedMarkup = ["name", "amount"].map((id) => cloned.cell("r1", id).outerHTML);
    cleanup();
    const mixed = await setup({ renderer: true });
    await mixed.change(pin(mixed.api, ["name", "status", "amount"]));
    const sorted = (html: string): string[] =>
      html
        .replace("inset-inline-start: 0;", "inset-inline-start: 0px;")
        .split(/(?=\s[\w-]+=")|>/)
        .sort();
    expect(clonedMarkup.map(sorted)).toEqual(
      ["name", "amount"].map((id) => sorted(mixed.cell("r1", id).outerHTML)),
    );
  });

  it("mounts one set of cells under StrictMode", async () => {
    const { columnsOf, cell } = await setup({ strict: true });
    expect(columnsOf("r0")).toEqual(["1:name", "2:status", "3:amount"]);
    expect(cell("r0", "name").textContent).toBe("name 0");
  });

  it("keeps cell elements and DOM focus through a resize, hide, show and reorder", async () => {
    const { api, cell, columnsOf, change } = await setup();
    const status = cell("r1", "status");
    act(() => void api.focusCell("r1", "status"));
    status.focus();
    await change(() => void api.setColumnWidth("name", 140));
    expect(cell("r1", "status")).toBe(status);
    expect(status.style.insetInlineStart).toBe("140px");
    expect(cell("r1", "name").style.inlineSize).toBe("140px");
    await change(() => void api.setColumnVisibility("name", false));
    expect(columnsOf("r1")).toEqual(["1:status", "2:amount"]);
    expect(document.activeElement).toBe(status);
    await change(() => void api.setColumnVisibility("name", true));
    expect(columnsOf("r1")).toEqual(["1:name", "2:status", "3:amount"]);
    expect(cell("r1", "name").textContent).toBe("name 1");
    expect(document.activeElement).toBe(status);
    await change(() => void api.setColumnOrder(["amount", "name", "status"]));
    expect(columnsOf("r1")).toEqual(["1:amount", "2:name", "3:status"]);
  });

  it("changes owner when a pane gains or loses its last app renderer", async () => {
    const { api, cell, columnsOf, change } = await setup({ renderer: true });
    await change(() => void api.setColumnVisibility("status", false));
    expect(columnsOf("r2")).toEqual(["1:name", "2:amount"]);
    expect(cell("r2", "amount").textContent).toBe("2");
    await change(() => void api.setColumnVisibility("status", true));
    expect(columnsOf("r2")).toEqual(["1:name", "2:status", "3:amount"]);
    expect(cell("r2", "status").textContent).toBe("r2");
  });
});

describe("a main pane with text cells and app renderers", () => {
  it("keeps the cells in column order through hide, show, reorder and resize", async () => {
    const { api, cell, columnsOf, change } = await setup({ renderer: true });
    const status = cell("r1", "status");
    const name = cell("r1", "name");
    expect(columnsOf("r1")).toEqual(["1:name", "2:status", "3:amount"]);
    await change(() => void api.setColumnVisibility("name", false));
    expect(columnsOf("r1")).toEqual(["1:status", "2:amount"]);
    await change(() => void api.setColumnVisibility("name", true));
    expect(columnsOf("r1")).toEqual(["1:name", "2:status", "3:amount"]);
    expect(cell("r1", "name")).not.toBe(name);
    expect(cell("r1", "name").textContent).toBe("name 1");
    for (const order of [
      ["status", "name", "amount"],
      ["amount", "name", "status"],
      ["name", "amount", "status"],
      ["name", "status", "amount"],
    ]) {
      await change(() => void api.setColumnOrder(order));
      expect(columnsOf("r1")).toEqual(order.map((id, i) => `${i + 1}:${id}`));
      expect(cell("r1", "status")).toBe(status);
    }
    await change(() => void api.setColumnWidth("name", 140));
    expect(status.parentElement!.style.insetInlineStart).toBe("140px");
    expect(cell("r1", "amount").style.insetInlineStart).toBe("230px");
    // The app renderer mounted once, for its own row.
    expect(status.querySelector("[data-mounted-for]")!.getAttribute("data-mounted-for")).toBe("r1");
  });

  it("puts an app renderer that comes back before the text cells that stayed", async () => {
    const { api, cell, columnsOf, change } = await setup({ renderer: true });
    await change(() => void api.setColumnOrder(["status", "name", "amount"]));
    const name = cell("r1", "name");
    act(() => void api.focusCell("r1", "name"));
    name.focus();
    await change(() => void api.setColumnVisibility("status", false));
    await change(() => void api.setColumnVisibility("status", true));
    expect(columnsOf("r1")).toEqual(["1:status", "2:name", "3:amount"]);
    expect(cell("r1", "name")).toBe(name);
    expect(document.activeElement).toBe(name);
  });

  it("never takes an app renderer that stays out of the document (focus, frames)", async () => {
    const { api, cell, columnsOf, change } = await setup({ renderer: true });
    const positioner = cell("r1", "status").parentElement!;
    const removed = new Set<Node>();
    const observer = new MutationObserver((records) => {
      for (const record of records) for (const node of record.removedNodes) removed.add(node);
    });
    observer.observe(positioner.parentElement!, { childList: true });
    await change(() => void api.setColumnOrder(["status", "name", "amount"]));
    expect(columnsOf("r1")).toEqual(["1:status", "2:name", "3:amount"]);
    await change(() => void api.setColumnOrder(["name", "amount", "status"]));
    expect(columnsOf("r1")).toEqual(["1:name", "2:amount", "3:status"]);
    observer.disconnect();
    expect(removed.size).toBeGreaterThan(0);
    expect(removed.has(positioner)).toBe(false);
  });

  it("writes the text of a cell with format rules, which React owns", async () => {
    const { api, cell, columnsOf, change } = await setup({
      overlay: { id: "status", cellClassName: "tone" } as unknown as ColumnOverlay<Row>,
    });
    expect(cell("r1", "status").textContent).toBe("s1");
    expect(cell("r1", "status").classList.contains("tone")).toBe(true);
    await change(() => void api.setColumnOrder(["status", "name", "amount"]));
    expect(columnsOf("r1")).toEqual(["1:status", "2:name", "3:amount"]);
    expect(cell("r1", "status").textContent).toBe("s1");
  });

  it("mounts one set of cells under StrictMode", async () => {
    const { columnsOf, cell } = await setup({ renderer: true, strict: true });
    expect(columnsOf("r0")).toEqual(["1:name", "2:status", "3:amount"]);
    expect(cell("r0", "name").textContent).toBe("name 0");
  });
});

describe("app renderers of one grid share their portal handlers", () => {
  it("an event inside a portal is of the cell and row that rendered it", async () => {
    const portal = document.body.appendChild(document.createElement("div"));
    const { api, change } = await setup({
      overlay: {
        id: "status",
        renderCell: ({ rowId }: { rowId: string }) =>
          createPortal(<b data-portal-of={rowId}>{rowId}</b>, portal),
      } as unknown as ColumnOverlay<Row>,
    });
    const menus: unknown[] = [];
    api.events.cellContextMenu.subscribe((event) => {
      menus.push([event.rowId, event.columnId]);
    });
    await change(() => void api.selectRows(["r0"]));
    for (const rowId of ["r1", "r3"]) {
      const inside = portal.querySelector(`[data-portal-of="${rowId}"]`)!;
      await change(() => void fireEvent.contextMenu(inside, { clientX: 1, clientY: 1 }));
    }
    expect(menus).toEqual([
      ["r1", "status"],
      ["r3", "status"],
    ]);
    // `contextMenuSelection` is "preserve" by default, also for what is drawn elsewhere.
    expect(["r0", "r1", "r3"].map((rowId) => api.isRowSelected(rowId))).toEqual([
      true,
      false,
      false,
    ]);
    portal.remove();
  });
});

describe("after a sort", () => {
  it("rewrites the row and column ARIA indexes and keeps text with its row", async () => {
    const { api, rows, columnsOf, change } = await setup();
    await change(() => void api.setSort([...byAmountDesc]));
    expect(rows().map((r) => r.getAttribute("data-bmesh-row-id"))).toEqual([
      "r4",
      "r3",
      "r2",
      "r1",
      "r0",
    ]);
    expect(rows().map((r) => r.getAttribute("aria-rowindex"))).toEqual(["2", "3", "4", "5", "6"]);
    for (const row of rows()) {
      const id = row.getAttribute("data-bmesh-row-id")!;
      expect(columnsOf(id)).toEqual(["1:name", "2:status", "3:amount"]);
      expect(row.textContent).toBe(`name ${id.slice(1)}s${id.slice(1)}${id.slice(1)}`);
    }
  });

  it.each([false, true])(
    "focus stays on the same row's cell (app renderer: %s)",
    async (renderer) => {
      const { api, cell, change } = await setup({ renderer });
      act(() => void api.focusCell("r1", "amount"));
      cell("r1", "amount").focus();
      await change(() => void api.setSort([...byAmountDesc]));
      expect(document.activeElement).toBe(cell("r1", "amount"));
      expect(cell("r1", "amount").closest("[aria-rowindex]")!.getAttribute("aria-rowindex")).toBe(
        "5",
      );
    },
  );

  it("focus never falls to the body when the focused row leaves the window", async () => {
    const { api, cell, change } = await setup({ rows: 500 });
    act(() => void api.focusCell("r1", "amount"));
    cell("r1", "amount").focus();
    await change(() => void api.setSort([...byAmountDesc]));
    expect(document.activeElement).not.toBe(document.body);
  });

  it("an app renderer never shows state of another row", async () => {
    const { api, container, change } = await setup({ renderer: true, rows: 500 });
    const states = (): string[][] =>
      [...container.querySelectorAll("[data-mounted-for]")].map((el) => [
        el.getAttribute("data-mounted-for")!,
        el.textContent!,
      ]);
    const before = states().map(([id]) => id);
    await change(() => void api.setSort([...byAmountDesc]));
    const after = states();
    expect(after.length).toBeGreaterThan(5);
    expect(after.map(([id]) => id)).not.toEqual(before);
    for (const [mountedFor, shown] of after) expect(mountedFor).toBe(shown);
  });
});
