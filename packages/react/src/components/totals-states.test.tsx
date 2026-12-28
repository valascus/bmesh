// @vitest-environment happy-dom
/** Footer, group rows and empty states in the corners (review of P7-c/d). */
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  InMemoryAdapter,
  querySurface,
  totals,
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

describe("T-AG-17 grouped view", () => {
  it.each([true, false])(
    "the app's own min of a date in the group rows, with the totals option: %s",
    async (hasTotals) => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      let problem = "";
      try {
        const page = await open(items, {
          ...(hasTotals ? {} : { totals: undefined as never }),
          initialState: { groupBy: [{ field: "account" }] } as never,
        });
        api.setAggregations([{ function: "min", field: "due", as: "due" }] as never);
        await settle();
        if (!page.grid()) problem = "no grid";
      } catch (error) {
        problem = String(error);
      }
      expect(problem).toBe("");
    },
  );

  it("groups of one currency each: a subtotal says which one", async () => {
    const page = await open(items, { initialState: { groupBy: [{ field: "account" }] } as never });
    const cells = [...page.container.querySelectorAll(".bmesh-group-aggregation")].map(
      (cell) => cell.textContent,
    );
    expect(cells).toHaveLength(2);
    // The column is one of pounds: the symbol says it, as in its cells.
    expect(cells[0]).toBe("£2.00");
    expect(cells[1]).toMatch(/EUR/);
  });
});

describe("T-AG-14 counts", () => {
  const approximate =
    (count: number) =>
    (inner: InMemoryAdapter<Item>): Partial<Adapter<Item>> => ({
      capabilities: { ...inner.capabilities, totalCount: "approximate" },
      async getRows(query, ctx) {
        const answer = await inner.getRows(query, ctx);
        if (answer.ok) answer.value.totalCount = count;
        return answer;
      },
    });
  it.each([0, 1, 2, 9])(
    "an estimate of %s for 3 rows: never less than what is loaded",
    async (n) => {
      const page = await open(items, {}, approximate(n));
      expect(page.container.querySelectorAll("[data-bmesh-row-id]")).toHaveLength(3);
      const said = Number(/\d+/.exec(page.footer()?.textContent ?? "")?.[0] ?? 3);
      expect(page.footer()?.textContent).toMatch(/about/i);
      expect(said).toBeGreaterThanOrEqual(3);
    },
  );
  it.each([0, 1, 2, 9])("the count footer with an estimate of %s for 3 rows", async (n) => {
    const page = await open(items, {}, approximate(n), "count");
    const text = page.footer()?.textContent ?? "none";
    const said = Number(/\d+/.exec(text)?.[0] ?? 3);
    expect(said, text).toBeGreaterThanOrEqual(3);
  });
});

describe("T-AG-14 rows of the footer", () => {
  it("aria-rowcount counts a footer row only while there is one", async () => {
    const page = await open([]);
    expect(page.footer()).toBeNull();
    const rows = [...page.container.querySelectorAll('[role="row"]')].length;
    expect(Number(page.grid()!.getAttribute("aria-rowcount"))).toBeLessThanOrEqual(rows);
  });
  it("two dimensions with the same text are two lines", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const page = await open([
      item("a", { currency: "gbp" }),
      item("b", { currency: null }),
      item("c", { currency: "–" }),
    ]);
    expect(page.container.querySelectorAll('[data-bmesh-total="amount"] > div')).toHaveLength(3);
    expect(error.mock.calls.map((call) => String(call[0])).join()).not.toMatch(/same key/);
  });
});

describe("T-ST-08 empty states", () => {
  const text = (page: { container: HTMLElement }) =>
    page.container.querySelector(".bmesh-empty-state")?.textContent ?? "no empty state";
  const by = (field: string, value: string) =>
    ({ kind: "predicate", predicate: { field, op: "eq", value } }) as never;

  it("scope and a filter that hides all: no match; clearing keeps the scope", async () => {
    const page = await open(items);
    api.setFilterSlot("scope", by("account", "A"));
    api.setFilterSlot("quick:x", by("account", "B"));
    await settle();
    expect(text(page)).toContain("No rows match.");
    act(() => page.container.querySelector<HTMLElement>(".bmesh-empty-state button")!.click());
    await settle();
    expect(page.container.querySelectorAll("[data-bmesh-row-id]")).toHaveLength(2);
    expect(Object.keys(api.getFilterSlots())).toEqual(["scope"]);
  });
  it("scope alone that hides all: no rows yet, nothing to clear", async () => {
    const page = await open(items);
    api.setFilterSlot("scope", by("account", "Z"));
    await settle();
    expect(text(page)).toBe("No rows yet.");
  });
  it("params that hide all are not named as a filter, and no totals are shown", async () => {
    const page = await open([]);
    expect(text(page)).toBe("No rows yet.");
    expect(page.footer()).toBeNull();
  });
  it("a search of blanks is no filter", async () => {
    const page = await open([]);
    api.setSearch("   ");
    await settle(500);
    expect(text(page)).toBe("No rows yet.");
  });
  it("all groups collapsed: no empty state, and the totals are there", async () => {
    const page = await open(items, { initialState: { groupBy: [{ field: "account" }] } as never });
    expect(text(page)).toBe("no empty state");
    expect(page.footer()?.textContent).toContain("Total, 3 items");
    const count = Number(page.grid()!.getAttribute("aria-rowcount"));
    expect(Number(page.footer()!.getAttribute("aria-rowindex"))).toBe(count);
  });
  it("a filter with no rows is taken back: no empty words over the rows that load", async () => {
    let wait = 0;
    const page = await open(items, {}, (inner) => ({
      async getRows(query, ctx) {
        const answer = await inner.getRows(query, ctx);
        if (wait) await settleReal(wait);
        return answer;
      },
    }));
    api.setFilter(by("account", "Z"));
    await settle();
    expect(text(page)).toContain("No rows match.");
    wait = 100;
    act(() => void api.setFilter(by("account", "A")));
    await settle(40);
    expect(text(page)).not.toContain("No rows yet.");
    await settle(300);
    expect(text(page)).toBe("no empty state");
  });
});
