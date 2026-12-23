// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, renderHook } from "@testing-library/react";
import { createGrid, InMemoryAdapter, type ColumnDef } from "@bmesh/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { stubViewportSize, type ViewportStub } from "../hooks/test-viewport";
import { useToolbarModel } from "../toolbar/use-toolbar-model";
import type { ColumnHeaderSlotContext } from "../types/bmesh-props";
import { BMesh } from "./bmesh";

interface Row {
  id: string;
  matched: number;
  total: number;
}
const rows: readonly Row[] = [
  { id: "a", matched: 5, total: 10 },
  { id: "b", matched: 9, total: 10 },
  { id: "c", matched: 1, total: 10 },
];
const columns: readonly ColumnDef<Row>[] = [
  { id: "id", field: "id", type: "string" },
  {
    id: "share",
    header: "Share",
    type: "custom",
    valueGetter: (row) => `${row.matched} of ${row.total}`,
    sortValue: (row) => row.matched / row.total,
  },
  { id: "note", header: "Note", type: "custom", valueGetter: () => "-" },
];

let viewport: ViewportStub;
beforeEach(() => {
  viewport = stubViewportSize(320, 900);
});
afterEach(() => {
  cleanup();
  viewport.restore();
});

const setup = async (sorting = true) => {
  const adapter = new InMemoryAdapter<Row>({
    rows,
    columns,
    getRowId: (row) => row.id,
    capabilities: { sorting: { enabled: sorting, multi: sorting } },
  });
  const api = createGrid<Row>({ adapter, getRowId: (row) => row.id });
  const contexts = new Map<string, ColumnHeaderSlotContext<Row>>();
  const view = render(
    <BMesh
      api={api}
      aria-label="Items"
      renderColumnHeaderControls={(context) => {
        contexts.set(context.column.id, context);
        return null;
      }}
    />,
  );
  const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 100)));
  act(() => void api.start());
  await settle();
  const header = (id: string) =>
    view.container.querySelector<HTMLElement>(
      `[role="columnheader"][data-bmesh-column-id="${id}"]`,
    )!;
  const order = () => api.getLoadedRows().map(({ id }) => id);
  return { api, contexts, header, order, settle };
};

describe("T-CP-37 sorting from the header", () => {
  it("sorts a computed column by its `sortValue`; header, slot and toolbar agree", async () => {
    const { api, contexts, header, order, settle } = await setup();
    expect(header("share").getAttribute("aria-sort")).toBe("none");
    fireEvent.click(header("share"));
    await settle();
    expect(order()).toEqual(["c", "a", "b"]);
    expect(header("share").getAttribute("aria-sort")).toBe("ascending");
    expect(contexts.get("share")).toMatchObject({ canSort: true, sortDirection: "asc" });
    const { result } = renderHook(() => useToolbarModel(api));
    expect(result.current.sorting.levels).toMatchObject([{ columnId: "share", label: "Share" }]);
    act(() => void result.current.sorting.setDirection("share", "desc"));
    await settle();
    expect(order()).toEqual(["b", "a", "c"]);
    act(() => void result.current.sorting.remove("share"));
    expect(api.getState().sort ?? []).toEqual([]);
  });

  it("sorts with Enter on the header cell", async () => {
    const { api, header } = await setup();
    header("share").focus();
    fireEvent.keyDown(header("share"), { key: "Enter" });
    expect(api.getState().sort).toEqual([{ field: "share", direction: "asc" }]);
  });

  it("does not offer what the adapter cannot do: no `aria-sort`, no click, no menu entry", async () => {
    const { api, contexts, header } = await setup();
    expect(header("note").hasAttribute("aria-sort")).toBe(false);
    expect(contexts.get("note")!.canSort).toBe(false);
    fireEvent.click(header("note"));
    expect(api.getState().sort ?? []).toEqual([]);
    cleanup();
    const without = await setup(false);
    expect(without.header("id").hasAttribute("aria-sort")).toBe(false);
    expect(without.contexts.get("id")!.canSort).toBe(false);
    fireEvent.click(without.header("id"));
    expect(without.api.getState().sort ?? []).toEqual([]);
  });
});
