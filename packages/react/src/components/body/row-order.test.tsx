// @vitest-environment happy-dom
/**
 * The focused row that is kept outside the window stands in the document where the list says, so its
 * element never moves (INV-12, INV-20). A move ends a composition: `bmesh-editing-hands.spec.ts`.
 */
import { act, cleanup, render } from "@testing-library/react";
import {
  childRows,
  createGrid,
  err,
  getChildRowId,
  gridError,
  InMemoryAdapter,
  ok,
  type Adapter,
} from "@bmesh/core";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { BMesh } from "../bmesh";

interface Row {
  id: string;
  region: number;
  name: string;
  childCount: number;
}
afterEach(cleanup);
// happy-dom does not parse escaped attribute selectors: raw values.
beforeAll(() => vi.stubGlobal("CSS", { escape: (value: string) => value }));
afterAll(() => vi.unstubAllGlobals());
const settle = (ms = 60): Promise<void> =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });

type Kind = "flat" | "grouped" | "detail" | "child";
const setup = async (kind: Kind, failing = false) => {
  const adapter: Adapter<Row> = Object.assign(
    new InMemoryAdapter<Row>({
      rows: Array.from({ length: 300 }, (_, i) => ({
        id: `r${i}`,
        region: Math.floor(i / 3),
        name: `name ${i}`,
        childCount: 2,
      })),
      columns: [
        { id: "region", field: "region", type: "number" },
        { id: "name", field: "name", type: "string" },
      ],
      getRowId: (row) => row.id,
    }),
    kind === "child" && {
      getChildren: async () =>
        failing
          ? err(gridError("network", "down"))
          : ok([0, 1].map((i) => ({ id: `line${i}`, region: 0, name: "", childCount: 0 }))),
    },
  );
  const api = createGrid<Row>({
    adapter,
    getRowId: (row) => row.id,
    detailRows: kind === "detail",
    ...(kind === "child" ? { childRows: childRows() } : {}),
  });
  if (kind === "grouped") api.setGroupBy([{ field: "region" }]);
  const { container } = render(
    <BMesh api={api} {...(kind === "detail" ? { renderDetail: () => <i>detail</i> } : {})} />,
  );
  await settle();
  if (kind === "grouped") act(() => void api.expandAllGroups());
  act(() => void api.setViewport({ scrollTop: 32 * 100 }));
  await settle();
  return { api, container };
};
const G = (region: number): string => `group:region:number:${region}`;

describe("the place of the focused row in the document", () => {
  it.each([
    ["a row", "flat", "r105", undefined],
    ["a group", "grouped", G(27), undefined],
    ["a row of a group", "grouped", "r80", undefined],
    ["a row above its detail", "detail", "r105", "r105"],
    ["a row below a detail", "detail", "r105", "r104"],
    ["a child row", "child", getChildRowId("r105", "line1"), "r105"],
    ["the line that says that the children did not load", "child", undefined, "r105"],
  ] as const)("%s keeps it, above, below and across the window", async (_, kind, id, open) => {
    const { api, container } = await setup(kind, id === undefined);
    if (open !== undefined) {
      act(() => void (kind === "child" ? api.toggleChildren(open) : api.toggleDetail(open)));
      await settle();
    }
    const row = container.querySelector(
      id === undefined ? '[data-bmesh-child-status="error"]' : `[data-bmesh-row-id='${id}']`,
    )!;
    const focusable = row.querySelector<HTMLElement>("[data-bmesh-column-id]")!;
    act(() => focusable.focus());
    await settle();
    const active = document.activeElement;
    expect(row.contains(active)).toBe(true);

    let moves = 0;
    const observer = new MutationObserver((records) => {
      for (const { removedNodes } of records)
        for (const node of removedNodes) if (node.contains(row)) moves += 1;
    });
    observer.observe(container, { childList: true, subtree: true });
    // In steps that share rows, then in jumps from one side of the row to the other.
    for (const top of [110, 120, 130, 120, 110, 100, 90, 80, 70, 90, 100, 200, 10, 200, 100]) {
      act(() => void api.setViewport({ scrollTop: 32 * top }));
      await settle(20);
      expect(document.activeElement, `at ${top}`).toBe(active);
      const order = [...container.querySelectorAll(".bmesh-viewport [aria-rowindex]")].map((each) =>
        Number(each.getAttribute("aria-rowindex")),
      );
      expect(order, `at ${top}`).toEqual([...new Set(order)].sort((a, b) => a - b));
    }
    observer.disconnect();
    expect(moves).toBe(0);
  });
});
