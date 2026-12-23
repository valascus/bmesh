// @vitest-environment happy-dom
/** The totals row (P7 stream c): master plan §7.10 and §8.6, R-PRO-22, R-PRO-39, E-23, E-119, E-120. */
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  err,
  gridError,
  InMemoryAdapter,
  querySurface,
  totals,
  type Adapter,
  type AdapterCapabilities,
  type ColumnDef,
  type GridApi,
  type TotalsSpec,
} from "@bmesh/core";
import { settleReal } from "../hooks/test-adapters";
import { stubViewportSize, type ViewportStub } from "../hooks/test-viewport";
import { useGridApi } from "../hooks/use-grid-api";
import { useGridSelector } from "../hooks/use-grid-selector";
import { BMesh } from "./bmesh";
import { TotalsFooter, type TotalsFooterProps } from "./totals-footer";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

interface Item {
  id: string;
  account: string;
  currency: string;
  amount: string | null;
  fee: string | null;
}
const columns: readonly ColumnDef<Item>[] = [
  { id: "id", field: "id", type: "string", width: 80 },
  { id: "account", field: "account", type: "string", width: 100 },
  { id: "amount", field: "amount", type: "currency", currency: "GBP", width: 160 },
  { id: "fee", field: "fee", type: "currency", currency: "GBP", width: 160 },
  { id: "currency", field: "currency", type: "string", width: 90 },
];
const items: Item[] = [
  { id: "a", account: "A", currency: "GBP", amount: "1234.50", fee: null },
  { id: "b", account: "A", currency: "JPY", amount: "-1200", fee: null },
  { id: "c", account: "B", currency: "EUR", amount: "0.10", fee: null },
];
const inAccount = (value: string) =>
  ({ kind: "predicate", predicate: { field: "account", op: "eq", value } }) as never;

let stub: ViewportStub;
beforeEach(() => (stub = stubViewportSize()));
afterEach(() => {
  cleanup();
  stub.restore();
});

/** Totals answer only when they are told to, or fail. */
const serve = (rows: readonly Item[], capabilities: Partial<AdapterCapabilities> = {}) => {
  const inner = new InMemoryAdapter<Item>({
    rows,
    columns,
    getRowId: (row) => row.id,
    capabilities,
  });
  const server = {
    held: undefined as (() => void)[] | undefined,
    fails: false,
    asked: 0,
    rowsAsked: 0,
    adapter: undefined as unknown as Adapter<Item>,
    setData: (next: readonly Item[]) => inner.setData(next),
  };
  server.adapter = {
    capabilities: inner.capabilities,
    columns,
    subscribe: (observer) => inner.subscribe(observer),
    getGroupChildren: (request) => inner.getGroupChildren(request),
    async getRows(query, ctx) {
      if (ctx?.reason?.kind !== "aux") {
        server.rowsAsked += 1;
        return inner.getRows(query, ctx);
      }
      server.asked += 1;
      const answer = await inner.getRows(query, ctx);
      if (server.held) await new Promise<void>((resolve) => server.held!.push(resolve));
      return server.fails ? err(gridError("network", "down")) : answer;
    },
  };
  return server;
};

let api: GridApi<Item>;
let renders = 0;
const Page = ({
  adapter,
  spec = { columns: ["amount"], by: "currency" },
  footer = {},
}: {
  adapter: Adapter<Item>;
  spec?: TotalsSpec;
  footer?: TotalsFooterProps;
}) => {
  api = useGridApi<Item>({
    adapter,
    getRowId: (row) => row.id,
    querySurface: querySurface(),
    totals: totals(spec), // a new one with every render
  });
  renders = useGridSelector(api, (state) => state.totals?.count ?? -1);
  return <BMesh api={api} aria-label="Items" footer={<TotalsFooter {...footer} />} />;
};
const settle = (ms = 60) => act(async () => settleReal(ms));
const open = async (props: Parameters<typeof Page>[0]) => {
  const view = render(<Page {...props} />);
  await settle();
  return {
    ...view,
    footer: () => view.container.querySelector<HTMLElement>(".bmesh-footer"),
    grid: () => view.container.querySelector<HTMLElement>('[role="grid"], [role="treegrid"]')!,
    cell: (id: string) => view.container.querySelector<HTMLElement>(`[data-bmesh-total="${id}"]`),
    lines: (id: string) =>
      [...view.container.querySelectorAll(`[data-bmesh-total="${id}"] > div`)].map(
        (line) => line.textContent,
      ),
    label: () => view.container.querySelector(".bmesh-totals-label")?.textContent,
  };
};

describe("<TotalsFooter>", () => {
  it("T-AG-01 the label spans up to the first sum; one line per currency, in order, exact", async () => {
    const server = serve(items);
    const page = await open({ adapter: server.adapter });
    expect(page.label()).toBe("Total, 3 items");
    expect(page.lines("amount")).toEqual(["EUR 0.10", "GBP 1,234.50", "JPY \u22121,200"]);
    const label = page.container.querySelector(".bmesh-totals-label")!;
    expect(label.getAttribute("aria-colindex")).toBe("1");
    expect(label.getAttribute("aria-colspan")).toBe("2");
    expect((label as HTMLElement).style.maxInlineSize).toBe("180px");
    expect(page.cell("amount")!.getAttribute("aria-colindex")).toBe("3");
    expect(page.cell("amount")!.style.marginInlineStart).toBe("180px");
    expect(server.asked).toBe(1);
    // Its columns move, and it moves with them, without a request.
    act(() => void api.setColumnPinning("amount", "start"));
    expect(
      page.cell("amount")!.closest("[data-pinned-pane]")?.getAttribute("data-pinned-pane"),
    ).toBe("start");
    expect(page.cell("amount")!.getAttribute("aria-colindex")).toBe("1");
    expect(page.label()).toBeUndefined();
    expect(page.footer()!.getAttribute("aria-label")).toBe("Total, 3 items");
    act(() => void api.setColumnPinning("amount", "end"));
    expect(page.cell("amount")!.getAttribute("aria-colindex")).toBe("5");
    await settle();
    expect(server.asked).toBe(1);
  });

  it("T-AG-01 it is a row of the grid: the last one, and counted", async () => {
    const page = await open({ adapter: serve(items).adapter });
    expect(page.grid().getAttribute("aria-rowcount")).toBe("5"); // header, 3 rows, footer
    expect(page.footer()!.getAttribute("role")).toBe("row");
    expect(page.footer()!.getAttribute("aria-rowindex")).toBe("5");
    expect(page.footer()!.parentElement).toBe(page.grid());
    act(() => void api.setGroupBy([{ field: "account" }]));
    await settle();
    expect(page.grid().getAttribute("aria-rowcount")).toBe("4"); // header, 2 groups, footer
    expect(page.footer()!.getAttribute("aria-rowindex")).toBe("4");
  });

  it("T-AG-04 a group row shows its subtotals as amounts", async () => {
    const page = await open({ adapter: serve(items).adapter });
    act(() => void api.setGroupBy([{ field: "account" }]));
    await settle();
    const cells = [...page.container.querySelectorAll(".bmesh-group-aggregation")];
    expect(cells.map((cell) => cell.textContent)).toEqual([
      "GBP 1,234.50, JPY \u22121,200",
      "EUR 0.10",
    ]);
    expect(page.lines("amount")).toHaveLength(3);
  });

  it("T-AG-05 – when there was no amount to add", async () => {
    const page = await open({
      adapter: serve(items).adapter,
      spec: { columns: ["amount", "fee"], by: "currency" },
    });
    expect(page.lines("fee")).toEqual(["–"]);
  });

  it("T-AG-06 About N for an estimate, no number without a count, and no aria-rowcount then", async () => {
    const about = await open({ adapter: serve(items, { totalCount: "approximate" }).adapter });
    expect(about.label()).toBe("Total, about 3 items");
    expect(about.grid().getAttribute("aria-rowcount")).toBe("-1");
    expect(about.footer()!.hasAttribute("aria-rowindex")).toBe(false);
    cleanup();
    const none = await open({ adapter: serve(items, { totalCount: "none" }).adapter });
    expect(none.label()).toBe("Total");
    expect(none.lines("amount")).toHaveLength(3);
  });

  it("T-AG-06 the Count footer: exact, About N, or none; never the number of loaded rows", async () => {
    const Count = ({ adapter }: { adapter: Adapter<Item> }) => (
      <BMesh
        api={useGridApi({ adapter, getRowId: (row) => row.id })}
        aria-label="x"
        footer="count"
      />
    );
    const text = async (totalCount: "exact" | "approximate" | "none", rows = items) => {
      const view = render(<Count adapter={serve(rows, { totalCount }).adapter} />);
      await settle();
      const footer = view.container.querySelector(".bmesh-footer");
      const result = [footer?.textContent, footer?.getAttribute("aria-rowindex")];
      cleanup();
      return result;
    };
    expect(await text("exact")).toEqual(["3 rows", "5"]);
    expect(await text("approximate")).toEqual(["About 3 rows", null]);
    expect(await text("none")).toEqual([undefined, undefined]);
    expect(await text("exact", [])).toEqual([undefined, undefined]);
  });

  it("T-AG-13 one amount that cannot be read: its currency is not known, in words, and the others stay", async () => {
    const page = await open({
      adapter: serve([...items, { ...items[0]!, id: "x", amount: "?" }]).adapter,
    });
    expect(page.lines("amount")).toEqual(["EUR 0.10", "GBP not known", "JPY \u22121,200"]);
    expect(page.cell("amount")!.querySelector(".bmesh-status")!.textContent).toBe(
      "An amount could not be read, so this total is not known.",
    );
  });

  it("T-AG-14 an estimate that is too low is raised to the rows that are here", async () => {
    const server = serve(items, { totalCount: "approximate" });
    const { getRows } = server.adapter;
    server.adapter.getRows = async (query, ctx) => {
      const answer = await getRows(query, ctx);
      if (answer.ok) answer.value.totalCount = 1;
      return answer;
    };
    const page = await open({ adapter: server.adapter });
    expect(page.label()).toBe("Total, about 3 items");
  });

  it("T-AG-08 an adapter that cannot sum per currency: the count, and no request", async () => {
    const server = serve(items, {
      aggregations: { enabled: true, functions: ["sum"], byDimension: false },
    });
    const page = await open({ adapter: server.adapter });
    expect(page.footer()!.textContent).toBe("3 rows");
    expect(server.asked).toBe(0);
  });

  it("T-AG-09 the old sums are dimmed until the new ones come, and said once", async () => {
    const server = serve(items);
    const page = await open({ adapter: server.adapter });
    server.held = [];
    act(() => void api.setFilter(inAccount("B")));
    await settle();
    expect(page.container.querySelectorAll("[data-bmesh-row-id]")).toHaveLength(1);
    expect(page.footer()!.hasAttribute("data-bmesh-stale")).toBe(true);
    expect(page.footer()!.getAttribute("aria-busy")).toBe("true");
    expect(page.lines("amount")).toHaveLength(3);
    expect(page.label()).toBe("Total, 3 items");
    // Not a live region: a screen reader reads the row when it gets there, and nothing by itself.
    expect(page.footer()!.closest("[aria-live], [role=status], [role=alert]")).toBeNull();
    expect(page.footer()!.querySelector("[aria-live], [role=status], [role=alert]")).toBeNull();
    server.held.splice(0).forEach((answer) => answer());
    await settle();
    expect(page.footer()!.hasAttribute("data-bmesh-stale")).toBe(false);
    expect(page.footer()!.hasAttribute("aria-busy")).toBe(false);
    expect(page.lines("amount")).toEqual(["0.10"]);
    expect(page.label()).toBe("Total, 1 item");
  });

  it("T-AG-09 a failure says so and can be tried again; the rows stay", async () => {
    const server = serve(items);
    server.fails = true;
    const page = await open({ adapter: server.adapter });
    expect(page.container.querySelectorAll("[data-bmesh-row-id]")).toHaveLength(3);
    expect(page.container.querySelector('[data-bmesh-state="error"]')).toBeNull();
    expect(page.footer()!.querySelector("[role=alert]")!.textContent).toBe(
      "The totals could not be loaded.",
    );
    server.fails = false;
    server.rowsAsked = 0;
    // Reached by the arrow keys, like every error row: the grid stays one tab stop.
    act(() => page.container.querySelector<HTMLElement>('[role="columnheader"]')!.focus());
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(page.footer()!.contains(document.activeElement)).toBe(true);
    expect(page.grid().querySelectorAll('[tabindex="0"]')).toHaveLength(1);
    fireEvent.keyDown(document.activeElement!, { key: "Enter" });
    await settle(700);
    expect(page.lines("amount")).toHaveLength(3);
    expect(server.rowsAsked).toBe(0);
    expect(page.grid().contains(document.activeElement)).toBe(true);

    server.fails = true;
    act(() => void api.refresh());
    await settle(700); // twice within 500 ms is once
    server.fails = false;
    fireEvent.click(page.footer()!.querySelector("button")!);
    await settle(700);
    expect(page.lines("amount")).toHaveLength(3);
  });

  it("T-AG-10 a hidden totals column: the count takes its place, and no request", async () => {
    const server = serve(items);
    const page = await open({ adapter: server.adapter });
    act(() => void api.setColumnVisibility("amount", false));
    expect(page.footer()!.textContent).toBe("3 rows");
    act(() => void api.setColumnVisibility("amount", true));
    expect(page.lines("amount")).toHaveLength(3);
    await settle();
    expect(server.asked).toBe(1);
  });

  it("no rows, no footer", async () => {
    const page = await open({ adapter: serve(items).adapter });
    act(() => void api.setFilter(inAccount("nobody")));
    await settle();
    expect(page.footer()).toBeNull();
    expect(page.container.querySelector('[data-bmesh-state="no-results"]')).not.toBeNull();
  });

  it("the option by value: 50 renders ask for nothing, another spec asks once, the api is refused", async () => {
    const server = serve(items);
    const page = await open({ adapter: server.adapter });
    for (let i = 0; i < 50; i += 1) page.rerender(<Page adapter={server.adapter} />);
    await settle();
    expect(server.asked).toBe(1);
    expect(renders).toBe(3);
    page.rerender(<Page adapter={server.adapter} spec={{ columns: ["fee"], by: "currency" }} />);
    await settle();
    expect(server.asked).toBe(2);
    expect(page.lines("fee")).toEqual(["–"]);
    const refused = api.setTotals(undefined);
    expect(!refused.ok && refused.error.code).toBe("controlled-option");
  });

  it("strict mode: one request", async () => {
    const server = serve(items);
    render(
      <StrictMode>
        <Page adapter={server.adapter} />
      </StrictMode>,
    );
    await settle();
    expect([server.rowsAsked, server.asked]).toEqual([1, 1]);
  });

  it("renderTotal replaces the content of a cell; messages and the locale are the grid's", async () => {
    const page = await open({
      adapter: serve(items).adapter,
      footer: { renderTotal: ({ lines, columnId }) => `${columnId}:${lines.length}` },
    });
    expect(page.cell("amount")!.textContent).toBe("amount:3");
    act(() => {
      api.setLocale("de-DE");
      api.setMessages({ "totals.label": "Summe {count}" });
    });
    expect(page.label()).toBe("Summe 3");
    cleanup();
    const plain = await open({ adapter: serve(items).adapter });
    act(() => void api.setLocale("de-DE"));
    expect(plain.lines("amount")[1]).toBe("GBP 1.234,50");
  });

  it("no development warning about a footer in the grid", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await open({ adapter: serve(items).adapter });
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });
});
