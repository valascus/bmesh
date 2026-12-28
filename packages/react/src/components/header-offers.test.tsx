// @vitest-environment happy-dom
/** INV-23: the header, its menu and the toolbar offer what the grid takes, and nothing that it refuses. */
import { act, cleanup, render, renderHook } from "@testing-library/react";
import {
  createGrid,
  InMemoryAdapter,
  querySurface,
  type AdapterCapabilities,
  type ColumnDef,
} from "@bmesh/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { stubViewportSize, type ViewportStub } from "../hooks/test-viewport";
import { useToolbarModel } from "../toolbar/use-toolbar-model";
import type { ColumnFilterSlotContext, ColumnHeaderSlotContext } from "../types/bmesh-props";
import { BMesh } from "./bmesh";

interface Row {
  id: string;
  name: string;
  city: string;
  amount: number;
  extra: string;
}
const columns: readonly ColumnDef<Row>[] = [
  { id: "name", field: "name", type: "string" },
  { id: "city", field: "city", type: "string", groupable: false },
  { id: "amount", field: "amount", type: "currency" },
  { id: "bucket", field: "amount", type: "currency", groupable: true },
  { id: "extra", field: "extra", type: "custom" },
  { id: "derived", type: "custom", valueGetter: () => "-", filterValue: () => "-" },
];

let viewport: ViewportStub;
beforeEach(() => {
  viewport = stubViewportSize(320, 1_400);
});
afterEach(() => {
  cleanup();
  viewport.restore();
});

const declared: Record<string, Partial<AdapterCapabilities>> = {
  everything: {},
  "no sorting": { sorting: { enabled: false, multi: false } },
  "no grouping": { grouping: { enabled: false } },
  "no filtering": { filtering: { enabled: false, operators: [] } },
};

describe("INV-23 what is offered is what the grid takes", () => {
  it.each(Object.entries(declared))("%s", async (_, capabilities) => {
    const adapter = new InMemoryAdapter<Row>({
      rows: [{ id: "1", name: "a", city: "b", amount: 1, extra: "c" }],
      columns,
      getRowId: ({ id }) => id,
      capabilities,
    });
    if (capabilities.filtering) delete adapter.capabilities.search;
    const api = createGrid<Row>({
      adapter,
      getRowId: ({ id }) => id,
      querySurface: querySurface(),
    });
    const heads = new Map<string, ColumnHeaderSlotContext<Row>>();
    const filters = new Map<string, ColumnFilterSlotContext<Row>>();
    render(
      <BMesh
        api={api}
        aria-label="Items"
        renderColumnHeaderControls={(context) => {
          heads.set(context.column.id, context);
          return null;
        }}
        renderColumnFilterControl={(context) => {
          filters.set(context.column.id, context);
          return null;
        }}
      />,
    );
    const { result: toolbar } = renderHook(() => useToolbarModel(api));
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    expect([...heads.keys()]).toEqual(columns.map(({ id }) => id));
    const groups = toolbar.current.grouping.available.map(({ columnId }) => columnId);
    const isSearchable = toolbar.current.search.isAvailable;

    act(() => {
      for (const column of columns) {
        const { canSort, canGroup } = heads.get(column.id)!;
        const field = ("field" in column ? column.field : column.id) as never;
        const sorted = api.setSort([{ field, direction: "asc" }]).ok;
        const filtered = api.setColumnFilter(column.id, { op: "eq", value: "a" }).ok;
        expect([column.id, canSort, filters.has(column.id)]).toEqual([column.id, sorted, filtered]);
        // Another column of the same field can be one to group by: a query names the field.
        if (column.id !== "amount") {
          expect([column.id, canGroup]).toEqual([column.id, api.setGroupBy([{ field }]).ok]);
        }
        expect([column.id, groups.includes(column.id)]).toEqual([column.id, canGroup]);
      }
      expect([isSearchable, api.setSearch("a").ok]).toEqual(
        capabilities.filtering ? [false, false] : [true, true],
      );
    });
    expect(heads.get("amount")!.canGroup).toBe(false);
    api.destroy();
  });
});
