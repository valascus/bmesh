// @vitest-environment happy-dom
/**
 * A live change can send the focused row, which is outside the window, to the other side of it. Its
 * element must stay in place then too (INV-20): a move ends a composition and closes an open select.
 */
import { act, cleanup, render } from "@testing-library/react";
import { createGrid, InMemoryAdapter, keepOnTop } from "@bmesh/core";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { BMesh } from "../bmesh";
import { internalOf } from "../../internal-api";

interface Row {
  id: string;
  name: string;
}
afterEach(cleanup);
// happy-dom does not parse escaped attribute selectors: raw values.
beforeAll(() => vi.stubGlobal("CSS", { escape: (value: string) => value }));
afterAll(() => vi.unstubAllGlobals());
const settle = (ms = 60): Promise<void> =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });

it.each([
  ["from above the window to below it", 100, 150, 290],
  ["from below the window to above it", 200, 150, 10],
])("a live move of the focused row %s does not move its element", async (_, from, top, to) => {
  const rows: Row[] = Array.from({ length: 300 }, (_unused, i) => ({
    id: `r${i}`,
    name: `name ${i}`,
  }));
  const adapter = new InMemoryAdapter<Row>({
    rows,
    columns: [{ id: "name", field: "name", type: "string" }],
    getRowId: (row) => row.id,
  });
  const api = createGrid<Row>({ adapter, getRowId: (row) => row.id });
  const { container } = render(<BMesh api={api} />);
  await settle();
  act(() => void api.setViewport({ scrollTop: 32 * from }));
  await settle();
  const row = container.querySelector(`[data-bmesh-row-id='r${from}']`)!;
  act(() => row.querySelector<HTMLElement>("[data-bmesh-column-id]")!.focus());
  await settle();
  const active = document.activeElement;
  expect(row.contains(active)).toBe(true);
  act(() => void api.setViewport({ scrollTop: 32 * top }));
  await settle();

  let moves = 0;
  const count = (records: MutationRecord[]): void => {
    for (const { removedNodes } of records)
      for (const node of removedNodes) if (node.contains(row)) moves += 1;
  };
  const observer = new MutationObserver(count);
  observer.observe(container, { childList: true, subtree: true });
  const next = [...rows];
  next.splice(to, 0, ...next.splice(from, 1));
  act(() => adapter.setData(next));
  await settle(200);
  count(observer.takeRecords());
  observer.disconnect();
  expect(internalOf(api)._displayRows().indexOf(`r${from}`)).toBe(to);
  expect(document.activeElement).toBe(active);
  expect(moves).toBe(0);
});

it("a focused row that is kept on top stays in place in every scroll, and the rows are in order", async () => {
  const adapter = new InMemoryAdapter<Row>({
    rows: Array.from({ length: 300 }, (_unused, i) => ({ id: `r${i}`, name: `name ${i}` })),
    columns: [{ id: "name", field: "name", type: "string" }],
    getRowId: (row) => row.id,
  });
  const api = createGrid<Row>({ adapter, getRowId: (row) => row.id, keepOnTop: keepOnTop() });
  const { container } = render(<BMesh api={api} />);
  await settle();
  act(() => void api.keepOnTop!(["r2", "r120"]));
  await settle();
  const row = container.querySelector("[data-bmesh-row-id='r120']")!;
  act(() => row.querySelector<HTMLElement>("[data-bmesh-column-id]")!.focus());
  await settle();
  const active = document.activeElement;
  expect(row.contains(active)).toBe(true);
  let moves = 0;
  const count = (records: MutationRecord[]): void => {
    for (const { removedNodes } of records)
      for (const node of removedNodes) if (node.contains(row)) moves += 1;
  };
  const observer = new MutationObserver(count);
  observer.observe(container, { childList: true, subtree: true });
  for (const top of [5, 10, 20, 60, 110, 120, 200, 0, 119, 0]) {
    act(() => void api.setViewport({ scrollTop: 32 * top }));
    await settle(20);
    expect(document.activeElement, `at ${top}`).toBe(active);
    const order = [...container.querySelectorAll(".bmesh-viewport [aria-rowindex]")].map((each) =>
      Number(each.getAttribute("aria-rowindex")),
    );
    expect(order, `at ${top}`).toEqual([...new Set(order)].sort((a, b) => a - b));
  }
  count(observer.takeRecords());
  observer.disconnect();
  expect(moves).toBe(0);
});
