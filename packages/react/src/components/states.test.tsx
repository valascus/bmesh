// @vitest-environment happy-dom
/** The states of the body (P7 stream d): master plan §8.10 and §8.16, R-APP-39, R-PRO-32, R-PRO-40, E-133, E-170. */
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  InMemoryAdapter,
  querySurface,
  type Adapter,
  type ColumnDef,
  type FilterExpr,
  type GridApi,
} from "@bmesh/core";
import { settleReal } from "../hooks/test-adapters";
import { stubViewportSize, type ViewportStub } from "../hooks/test-viewport";
import { useGridApi, type UseGridApiOptions } from "../hooks/use-grid-api";
import type { GridEmptyRenderContext } from "../types/bmesh-props";
import { BMesh } from "./bmesh";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

interface Item {
  id: string;
  name: string;
  due: number;
}
const columns: readonly ColumnDef<Item>[] = [
  { id: "id", field: "id", type: "string" },
  { id: "name", field: "name", type: "string" },
  { id: "due", field: "due", type: "number" },
];
const items: Item[] = [
  { id: "a", name: "Alpha", due: 10 },
  { id: "b", name: "Beta", due: 30 },
];
const getRowId = (row: Item) => row.id;
const named = (value: string): FilterExpr<Item> => ({
  kind: "predicate",
  predicate: { field: "name", op: "eq", value },
});

let stub: ViewportStub;
beforeEach(() => (stub = stubViewportSize()));
afterEach(() => {
  cleanup();
  stub.restore();
});

const serve = (rows: readonly Item[]) => {
  const inner = new InMemoryAdapter<Item>({ rows, columns, getRowId });
  const server = { asked: 0, held: undefined as (() => void)[] | undefined };
  const adapter: Adapter<Item> = {
    capabilities: inner.capabilities,
    columns,
    async getRows(query, ctx) {
      server.asked += 1;
      const answer = await inner.getRows(query, ctx);
      if (server.held) await new Promise<void>((resolve) => server.held!.push(resolve));
      return answer;
    },
  };
  return Object.assign(server, { adapter });
};

let api: GridApi<Item>;
let context: GridEmptyRenderContext | undefined;
const Page = ({
  isCustom,
  ...options
}: Omit<UseGridApiOptions<Item>, "getRowId"> & { isCustom?: boolean }) => {
  api = useGridApi<Item>({ getRowId, ...options });
  return (
    <BMesh
      api={api}
      aria-label="Items"
      {...(isCustom && { renderEmpty: (own: GridEmptyRenderContext) => ((context = own), "none") })}
    />
  );
};
const surface = querySurface<Item>({ searchDebounceMs: 0 });
const settle = (ms = 60) => act(async () => settleReal(ms));
const open = async (rows: readonly Item[], options: Partial<Parameters<typeof Page>[0]> = {}) => {
  const server = serve(rows);
  context = undefined;
  const { container } = render(
    <Page adapter={server.adapter} querySurface={surface} {...options} />,
  );
  await settle();
  const find = (selector: string) => container.querySelector<HTMLElement>(selector);
  return {
    server,
    container,
    find,
    shown: () => container.querySelectorAll("[data-bmesh-row-id]").length,
  };
};

describe("empty states", () => {
  it("T-ST-01 no data: says so, and has nothing to clear", async () => {
    const page = await open([]);
    expect(page.find('[data-bmesh-state="empty"] [role="status"]')!.textContent).toBe(
      "No rows yet.",
    );
    expect(page.find("[data-bmesh-state] button")).toBeNull();
    cleanup();
    await open([], { isCustom: true });
    expect(context).toMatchObject({ reason: "no-data", hasFilter: false, activeSlots: [] });
  });

  it("T-ST-02 no results: every kind of filter is one, by its name", async () => {
    await open(items, { isCustom: true });
    const cases: readonly (readonly [string, (on: boolean) => unknown])[] = [
      ["user", (on) => api.setFilter(on ? named("x") : undefined)],
      ["view", (on) => api.setColumnFilter("name", on ? { op: "contains", value: "x" } : null)],
      ["search", (on) => api.setSearch(on ? "zzz" : "")],
      ["quick:mine", (on) => api.setFilterSlot("quick:mine", on ? named("x") : undefined)],
    ];
    for (const [name, set] of cases) {
      context = undefined;
      act(() => void set(true));
      await settle();
      expect(context, name).toMatchObject({
        reason: "no-results",
        hasFilter: true,
        activeSlots: [name],
      });
      act(() => void set(false));
      await settle();
    }
    // The app's own filter has the name of a slot too: said once.
    act(() => {
      api.setFilter(named("x"));
      api.setFilterSlot("user", named("x"));
    });
    await settle();
    expect(context!.activeSlots).toEqual(["user"]);
  });

  it("T-ST-03 Clear filters clears them all with one request, and keeps the order and the groups", async () => {
    const page = await open(items, { filterDebounceMs: 5 });
    act(() => {
      api.setSort([{ field: "name", direction: "desc" }]);
      api.setFilter(named("Alpha"));
      api.setFilterSlot("quick:mine", named("x"));
      api.setColumnFilter("name", { op: "contains", value: "x" });
      api.setSearch("zzz");
    });
    await settle();
    expect(page.find("[data-bmesh-state]")!.textContent).toContain("No rows match.");
    page.server.asked = 0;
    fireEvent.click(page.find("[data-bmesh-state] button")!);
    await settle();
    expect(page.shown()).toBe(2);
    expect(page.server.asked).toBe(1);
    expect(api.getSearch()).toBeUndefined();
    expect(api.getFilterSlots()).toEqual({});
    expect(api.getState()).toMatchObject({ sort: [{ field: "name", direction: "desc" }] });
    expect(api.getState().filter).toBeUndefined();
  });

  it("T-ST-07 the scope is no filter: no data with it alone, and nothing clears it", async () => {
    const scoped = querySurface<Item>({ searchDebounceMs: 0, filterSlots: { scope: named("x") } });
    const page = await open(items, { querySurface: scoped, isCustom: true });
    expect(context).toMatchObject({ reason: "no-data", hasFilter: false, activeSlots: [] });
    act(() => context!.clearFilters());
    await settle();
    expect(page.server.asked).toBe(1);

    act(() => {
      api.setFilterSlot("scope", named("Alpha"));
      api.setSearch("zzz");
    });
    await settle();
    expect(context).toMatchObject({ reason: "no-results", activeSlots: ["search"] });
    act(() => context!.clearFilters());
    await settle();
    expect(Object.keys(api.getFilterSlots())).toEqual(["scope"]);
    expect(page.shown()).toBe(1);
  });

  it("T-ST-07 a grid without the query surface: its own filters only", async () => {
    const server = serve(items);
    render(<Page adapter={server.adapter} isCustom />);
    await settle();
    act(() => void api.setFilter(named("x")));
    await settle();
    expect(context).toMatchObject({ reason: "no-results", activeSlots: ["user"] });
    act(() => context!.clearFilters());
    await settle();
    expect(document.querySelectorAll("[data-bmesh-row-id]")).toHaveLength(2);
  });

  it("T-ST-06 the focus stays on the header; ArrowDown goes to the state, Enter clears the filters", async () => {
    const page = await open(items);
    const header = page.find('[role="columnheader"][data-bmesh-column-id="name"]')!;
    act(() => header.focus());
    const viewport = page.find(".bmesh-viewport");
    act(() => void api.setSearch("zzz"));
    await settle();
    expect(document.activeElement).toBe(header);
    expect(page.find(".bmesh-viewport")).toBe(viewport);
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(page.find("[data-bmesh-state-cell]"));
    fireEvent.keyDown(document.activeElement!, { key: "Enter" });
    await settle();
    expect(page.shown()).toBe(2);
    expect(page.find("[data-bmesh-state]")).toBeNull();
    expect(page.find(".bmesh")!.contains(document.activeElement)).toBe(true);
    expect(page.container.querySelectorAll('.bmesh [tabindex="0"]')).toHaveLength(1);
  });
});

describe("T-ST-04 a new query while the old rows are here", () => {
  it("the old rows stay, marked as old and busy, until the answer", async () => {
    const page = await open(items);
    const grid = page.find('[data-bmesh-part="grid"]')!;
    expect(grid.hasAttribute("data-bmesh-stale")).toBe(false);
    page.server.held = [];
    act(() => void api.setFilter(named("Beta")));
    await settle();
    expect(page.shown()).toBe(2);
    expect(grid.hasAttribute("data-bmesh-stale")).toBe(true);
    expect(grid.getAttribute("aria-busy")).toBe("true");
    page.server.held.splice(0).forEach((answer) => answer());
    await settle();
    expect(page.shown()).toBe(1);
    expect(grid.hasAttribute("data-bmesh-stale")).toBe(false);
    expect(grid.hasAttribute("aria-busy")).toBe(false);
  });

  it("the first load has no old rows: the skeleton", async () => {
    const server = serve(items);
    server.held = [];
    const { container } = render(<Page adapter={server.adapter} />);
    await settle();
    expect(container.querySelector('[data-bmesh-state="loading"]')).not.toBeNull();
    expect(container.querySelector("[data-bmesh-stale]")).toBeNull();
  });
});

describe("the clock", () => {
  it("formats and class rules read the injected one; without it, the system's", async () => {
    let now = 20;
    const isLate = (due: unknown, at: number) => (Number(due) < at ? "late" : "open");
    const options = {
      columns: [
        {
          id: "due",
          formatValue: (value: unknown, _row: Item, _column: unknown, ctx: { now(): number }) =>
            isLate(value, ctx.now()),
          cellClassName: ((value: unknown, _row: Item, ctx: { now(): number }) =>
            isLate(value, ctx.now())) as never,
        },
      ],
    } as unknown as Partial<UseGridApiOptions<Item>>;
    const page = await open(items, { ...options, clock: { now: () => now, timeZone: "UTC" } });
    const due = (id: string) =>
      page.find(`[data-bmesh-row-id="${id}"] [data-bmesh-column-id="due"]`)!;
    expect([due("a").textContent, due("b").textContent]).toEqual(["late", "open"]);
    expect([due("a").classList.contains("late"), due("b").classList.contains("late")]).toEqual([
      true,
      false,
    ]);
    now = 40;
    expect(api.getFormattedCellValue("b", "due")).toBe("late");
    cleanup();
    // 1970 is long ago.
    await open([{ id: "a", name: "x", due: Date.now() - 60_000 }], options);
    expect(api.getFormattedCellValue("a", "due")).toBe("late");
  });
});
