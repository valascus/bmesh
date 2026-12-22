// @vitest-environment happy-dom
/** Independent review of P4 (2026-12-22): failing reproductions. */
import { act, cleanup, render } from "@testing-library/react";
import { createGrid, InMemoryAdapter, type Adapter, type GridApi } from "@bmesh/core";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { BMesh } from "./bmesh";

interface Row {
  id: string;
  region: number;
  name: string;
}
afterEach(cleanup);
// happy-dom does not parse escaped attribute selectors: raw values, and ids without quotes.
beforeAll(() => vi.stubGlobal("CSS", { escape: (value: string) => value }));
afterAll(() => vi.unstubAllGlobals());
const settle = (ms = 120): Promise<void> =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
const row = (id: string, region: number): Row => ({ id, region, name: `name ${id}` });
const G = (region: number): string => `group:region:number:${region}`;

const setup = async (rows: readonly Row[], detail = false, grouped = true) => {
  const memory = (data: readonly Row[]) =>
    new InMemoryAdapter<Row>({
      rows: data,
      columns: [
        { id: "region", field: "region", type: "number" },
        { id: "name", field: "name", type: "string" },
      ],
      getRowId: (r) => r.id,
    });
  let inner = memory(rows);
  /** ms per group; the group list answers at once. */
  const delay: Record<string, number> = {};
  const adapter: Adapter<Row> = {
    capabilities: inner.capabilities,
    columns: inner.columns,
    getRows: (query) => inner.getRows(query),
    async getGroupChildren(req) {
      const ms = delay[String(req.path[0]?.key)] ?? 0;
      if (ms > 0) await new Promise((resolve) => setTimeout(resolve, ms));
      return inner.getGroupChildren(req);
    },
  };
  const api: GridApi<Row> = createGrid<Row>({
    adapter,
    getRowId: (r) => r.id,
    detailRows: detail,
    initialState: {
      version: 3,
      columns: { order: [], widths: {}, hidden: [], pinned: {} },
      sort: undefined,
      groupBy: grouped ? [{ field: "region" }] : [],
      expandedGroups: [],
      expandedDetail: [],
      selection: { kind: "explicit", rowIds: [] },
    },
  });
  const view = render(
    <BMesh api={api} {...(detail ? { renderDetail: () => <i>detail</i> } : {})} />,
  );
  await settle();
  return { api, delay, setRows: (next: readonly Row[]) => void (inner = memory(next)), ...view };
};
const mounted = (container: HTMLElement): string[] =>
  [...container.querySelectorAll<HTMLElement>("[data-bmesh-row-id]")].map(
    (e) => e.getAttribute("data-bmesh-row-id")!,
  );
const tops = (container: HTMLElement): string[] =>
  [...container.querySelectorAll<HTMLElement>("[data-bmesh-row-id]")].map(
    (e) => e.parentElement!.style.transform,
  );
const cell = (id: string): HTMLElement =>
  document
    .querySelector<HTMLElement>(`[data-bmesh-row-id='${id}']`)!
    .querySelector<HTMLElement>("[data-bmesh-column-id]")!;
const focusedRow = (): string | null | undefined =>
  document.activeElement?.closest("[data-bmesh-row-id]")?.getAttribute("data-bmesh-row-id");

describe("REVIEW P4 react", () => {
  it("REVIEW-20 a focused group row scrolled out of the window stays mounted (INV-12)", async () => {
    const rows = Array.from({ length: 500 }, (_, i) => row(`r${i}`, i));
    const { api, container } = await setup(rows);
    act(() => cell(G(0)).focus());
    expect(focusedRow()).toBe(G(0));
    act(() => void api.setViewport({ scrollTop: 32 * 200 }));
    await settle();
    expect(mounted(container)).toContain(G(200));
    expect(document.activeElement).not.toBe(document.body);
    expect(focusedRow()).toBe(G(0));
  });

  it("REVIEW-20c control: flat view, a focused row scrolled out of the window stays mounted", async () => {
    const rows = Array.from({ length: 500 }, (_, i) => row(`r${i}`, 1));
    const { api } = await setup(rows, false, false);
    act(() => cell("r1").focus());
    act(() => void api.setViewport({ scrollTop: 32 * 200 }));
    await settle();
    expect(focusedRow()).toBe("r1");
  });

  it("REVIEW-20b grouped view, a focused data row scrolled out of the window stays mounted", async () => {
    const rows = Array.from({ length: 500 }, (_, i) => row(`r${i}`, 1));
    const { api } = await setup(rows);
    act(() => void api.toggleGroup(G(1)));
    await settle();
    act(() => cell("r1").focus());
    act(() => void api.setViewport({ scrollTop: 32 * 200 }));
    await settle();
    expect(focusedRow()).toBe("r1");
  });

  it("REVIEW-22 a row that moves between open groups is mounted once after a refresh", async () => {
    const { api, container, setRows, delay } = await setup([
      row("a", 1),
      row("b", 1),
      row("c", 2),
      row("d", 2),
    ]);
    act(() => void api.expandAllGroups());
    await settle();
    setRows([row("a", 1), row("c", 1), row("b", 2), row("d", 2)]);
    delay[2] = 80;
    act(() => void api.refresh());
    await settle(40);
    const during = mounted(container);
    await settle(200);
    expect(mounted(container)).toEqual([G(1), "a", "c", G(2), "b", "d"]);
    expect(during.length).toBe(new Set(during).size);
  });

  it("REVIEW-24 the painted text of a row that moved to another group is the new one", async () => {
    const { api, container, setRows } = await setup([row("a", 1), row("b", 1), row("c", 2)]);
    act(() => void api.expandAllGroups());
    await settle();
    act(() => void api.toggleGroup(G(1)));
    await settle();
    setRows([row("a", 1), { id: "b", region: 2, name: "NEW" }, row("c", 2)]);
    act(() => void api.refresh());
    await settle();
    expect(mounted(container)).toEqual([G(1), G(2), "b", "c"]);
    expect(container.querySelector('[data-bmesh-row-id="b"]')!.textContent).toContain("NEW");
  });

  it("REVIEW-27 aria-setsize follows a group that grew outside the window", async () => {
    const rows = [
      ...Array.from({ length: 200 }, (_, i) => row(`a${String(i).padStart(3, "0")}`, 1)),
      ...Array.from({ length: 10 }, (_, i) => row(`b${i}`, 2)),
    ];
    const { api, setRows } = await setup(rows);
    act(() => void api.expandAllGroups());
    await settle();
    act(() => void api.setViewport({ scrollTop: 32 * 100 }));
    await settle();
    const size = () =>
      document.querySelector("[data-bmesh-row-id='a105']")!.getAttribute("aria-setsize");
    expect(size()).toBe("200");
    setRows([...rows.slice(0, 200), row("b0", 1), ...rows.slice(201)]);
    act(() => void api.refresh());
    await settle();
    expect(api.getRenderRow("a105")).toMatchObject({ setSize: 201 });
    expect(size()).toBe("201");
  });

  it.each(["refetch", "sort"])(
    "REVIEW-28 open rows are repainted when %s brings new values at once",
    async (how) => {
      const { api, container, setRows } = await setup([row("a", 1), row("b", 1)]);
      act(() => void api.toggleGroup(G(1)));
      await settle();
      setRows([
        { ...row("a", 1), name: "NEW a" },
        { ...row("b", 1), name: "NEW b" },
      ]);
      await act(async () => {
        if (how === "refetch") api.refetch();
        else api.setSort([{ field: "name", direction: "asc" }]);
      });
      await settle();
      expect(api.getRow("a")).toMatchObject({ name: "NEW a" });
      expect(container.querySelector('[data-bmesh-row-id="a"]')!.textContent).toContain("NEW a");
    },
  );
});
