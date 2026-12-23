// @vitest-environment happy-dom
/** Amounts that cannot be read in group rows, and views without rows (second review of P7-c/d). */
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  InMemoryAdapter,
  querySurface,
  totals,
  viewState,
  type Adapter,
  type ColumnDef,
  type GridApi,
} from "@bmesh/core";
import { settleReal } from "../hooks/test-adapters";
import { stubViewportSize, type ViewportStub } from "../hooks/test-viewport";
import { useGridApi, type UseGridApiOptions } from "../hooks/use-grid-api";
import type { BMeshProps } from "../types/bmesh-props";
import { BMesh } from "./bmesh";
import { TotalsFooter } from "./totals-footer";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

interface Item {
  id: string;
  account: string;
  currency: string | null;
  amount: string | null;
  due: Date;
}
const columns: readonly ColumnDef<Item>[] = [
  { id: "id", field: "id", type: "string", width: 80 },
  { id: "account", field: "account", type: "string", width: 100 },
  { id: "amount", field: "amount", type: "currency", currency: "GBP", width: 160 },
  { id: "currency", field: "currency", type: "string", width: 90 },
  { id: "due", field: "due", type: "date", width: 90 },
];
const item = (id: string, over: Partial<Item> = {}): Item => ({
  id,
  account: "A",
  currency: "GBP",
  amount: "1.00",
  due: new Date(0),
  ...over,
});
const items = [item("a"), item("b", { account: "B", currency: "EUR" }), item("c")];

let stub: ViewportStub;
beforeEach(() => (stub = stubViewportSize()));
afterEach(() => {
  cleanup();
  stub.restore();
  vi.restoreAllMocks();
});

let api: GridApi<Item>;
type Options = Partial<UseGridApiOptions<Item>>;
const Page = ({
  options,
  footer,
}: {
  options: Options & { adapter: Adapter<Item> };
  footer: BMeshProps<Item>["footer"];
}) => {
  api = useGridApi<Item>({ getRowId: (row) => row.id, querySurface: querySurface(), ...options });
  return <BMesh api={api} aria-label="Items" {...(footer ? { footer } : {})} />;
};
const settle = (ms = 80) => act(async () => settleReal(ms));
const open = async (
  rows: readonly Item[],
  options: Options = {},
  over: (inner: InMemoryAdapter<Item>) => Partial<Adapter<Item>> = () => ({}),
  footer: BMeshProps<Item>["footer"] = <TotalsFooter />,
) => {
  const inner = new InMemoryAdapter<Item>({ rows, columns, getRowId: (row) => row.id });
  const adapter: Adapter<Item> = {
    capabilities: inner.capabilities,
    columns,
    subscribe: (observer) => inner.subscribe(observer),
    getGroupChildren: (request) => inner.getGroupChildren(request),
    getRows: (query, ctx) => inner.getRows(query, ctx),
    ...over(inner),
  };
  const view = render(
    <Page
      options={{ totals: totals({ columns: ["amount"], by: "currency" }), adapter, ...options }}
      footer={footer}
    />,
  );
  await settle();
  const { container } = view;
  return {
    container,
    inner,
    grid: () => container.querySelector('[role="grid"], [role="treegrid"]'),
    footer: () => container.querySelector(".bmesh-footer"),
  };
};

const text = (page: { container: HTMLElement }) =>
  page.container.querySelector(".bmesh-empty-state")?.textContent ?? "no empty state";
const by = (field: string, value: string) =>
  ({ kind: "predicate", predicate: { field, op: "eq", value } }) as never;
const groupCells = (page: { container: HTMLElement }) =>
  [...page.container.querySelectorAll(".bmesh-group-aggregation")].map((cell) => cell.textContent);
const bad = [
  item("a"),
  item("b", { amount: "(5.00)" }),
  item("c", { account: "B", currency: "EUR" }),
];

describe("T-AG-17 an amount that cannot be read, in the group rows", () => {
  const grouped = { initialState: { groupBy: [{ field: "account" }] } as never };
  it("summed by totals(): in words", async () => {
    const page = await open(bad, grouped);
    expect(groupCells(page)[0]).toContain("not known");
  });
  it.each([
    ["by currency", { by: "currency" }],
    ["without by", {}],
  ])(
    "the app's own aggregation, %s: in words, not an empty text or the code alone",
    async (_, over) => {
      const page = await open(bad, { ...grouped, totals: undefined as never });
      api.setAggregations([{ function: "sum", field: "amount", as: "amount", ...over }] as never);
      await settle();
      expect(groupCells(page)[0]).toMatch(/not known/);
    },
  );
  it("the app's own aggregation next to totals()", async () => {
    const page = await open(bad, grouped);
    api.setAggregations([
      { function: "sum", field: "amount", as: "amount", by: "currency" },
    ] as never);
    await settle();
    expect(groupCells(page)[0]).toMatch(/not known/);
  });
});

describe("T-ST-08 a view that filters everything away", () => {
  const views = { viewState: viewState() } as Options;
  it("says so, offers to clear, and clearing brings the rows and their totals", async () => {
    const page = await open(items, views);
    api.setFilterSlot("user", by("account", "Z"));
    api.setSearch("zzz");
    api.flushQuery();
    await settle();
    const view = api.getViewState();
    act(() => page.container.querySelector<HTMLElement>(".bmesh-empty-state button")!.click());
    await settle();
    expect(page.footer()?.textContent).toContain("Total, 3 items");
    act(() => void api.applyViewState(view));
    await settle();
    expect(text(page)).toContain("No rows match.");
    expect(page.footer()).toBeNull();
    act(() => page.container.querySelector<HTMLElement>(".bmesh-empty-state button")!.click());
    await settle();
    expect(page.container.querySelectorAll("[data-bmesh-row-id]")).toHaveLength(3);
    expect(page.footer()?.textContent).toContain("Total, 3 items");
  });
  it("by a column filter", async () => {
    const page = await open(items, views);
    api.setColumnFilter("account", { op: "eq", value: "Z" } as never);
    await settle();
    const view = api.getViewState();
    api.clearAllColumnFilters();
    await settle();
    act(() => void api.applyViewState(view));
    await settle();
    expect(text(page)).toContain("No rows match.");
    act(() => page.container.querySelector<HTMLElement>(".bmesh-empty-state button")!.click());
    await settle();
    expect(page.container.querySelectorAll("[data-bmesh-row-id]")).toHaveLength(3);
  });
  it("grouped, with the scope of the app", async () => {
    const page = await open(items, views);
    api.setFilterSlot("scope", by("account", "A"));
    api.setGroupBy([{ field: "account" }]);
    api.setFilterSlot("user", by("account", "B"));
    await settle();
    const view = api.getViewState();
    api.setFilterSlot("user", undefined);
    await settle();
    act(() => void api.applyViewState(view));
    await settle();
    expect(text(page)).toContain("No rows match.");
    act(() => page.container.querySelector<HTMLElement>(".bmesh-empty-state button")!.click());
    await settle();
    expect(page.footer()?.textContent).toContain("Total, 2 items");
  });
});
