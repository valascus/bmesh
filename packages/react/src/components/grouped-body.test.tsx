// @vitest-environment happy-dom
import { Sel } from "@bmesh/core";
import { act, cleanup, render } from "@testing-library/react";
import {
  InMemoryAdapter,
  createGrid,
  type Adapter,
  type GridApi,
  type ColumnOverlay,
} from "@bmesh/core";
import { afterEach, describe, expect, it } from "vitest";
import { BMesh } from "./bmesh";

interface Row {
  id: string;
  region: string;
  name: string;
  tags: { readonly since: Date; readonly list: readonly string[] };
}

afterEach(cleanup);
const settle = (): Promise<void> =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 120));
  });
const rowsOf = (count: number, name: string): Row[] =>
  Array.from({ length: count }, (_, i) => ({
    id: `r${i}`,
    region: "North",
    name: `${name} ${i}`,
    tags: { since: new Date(0), list: ["a"] },
  }));

const setup = (columns: readonly ColumnOverlay<Row>[] = []) => {
  const memory = (rows: readonly Row[]) =>
    new InMemoryAdapter<Row>({
      rows,
      columns: [
        { id: "region", field: "region", type: "string" },
        { id: "name", field: "name", type: "string" },
      ],
      getRowId: (r) => r.id,
    });
  const state = { inner: memory(rowsOf(3, "old")), hold: undefined as Promise<void> | undefined };
  const adapter: Adapter<Row> = {
    capabilities: state.inner.capabilities,
    columns: state.inner.columns,
    async getRows(query) {
      if (!query.groupBy?.length) await state.hold;
      return state.inner.getRows(query);
    },
  };
  const api: GridApi<Row> = createGrid<Row>({
    adapter,
    getRowId: (r) => r.id,
    columns,
    initialState: {
      version: 3,
      columns: { order: [], widths: {}, hidden: [], pinned: {} },
      sort: undefined,
      groupBy: [{ field: "region" }],
      expandedGroups: [],
      expandedDetail: [],
      selection: Sel.serialize(Sel.empty({}, [])),
    },
  });
  const setRows = (rows: readonly Row[]): void => {
    state.inner = memory(rows);
  };
  return { api, state, setRows, ...render(<BMesh api={api} />) };
};
const NORTH = 'group:region:string:"North"';

describe("grouped body", () => {
  it("a refresh repaints rows and group counts whose ids did not change", async () => {
    const { api, setRows, container } = setup();
    await settle();
    const count = () => container.querySelector(".bmesh-group-count")?.textContent;
    expect(count()).toBe("3 items");
    setRows(rowsOf(4, "old"));
    act(() => void api.refresh());
    await settle();
    expect(count()).toBe("4 items");

    act(() => void api.toggleGroup(NORTH));
    await settle();
    expect(container.textContent).toContain("old 3");
    setRows(rowsOf(4, "new"));
    act(() => void api.refresh());
    await settle();
    expect(container.textContent).toContain("new 3");
    expect(container.textContent).not.toContain("old");
  });

  it("a refresh renders no cell for identical data, and one row when one row changed", async () => {
    const rendered: string[] = [];
    const overlay = {
      id: "name",
      renderCell: ({ row }: { row: Row }) => {
        rendered.push(row.id);
        return row.name;
      },
    } as unknown as ColumnOverlay<Row>;
    const { api, setRows, container } = setup([overlay]);
    await settle();
    act(() => void api.toggleGroup(NORTH));
    await settle();
    await settle();
    const notified: string[] = [];
    for (const field of ["region", "name", "tags"]) {
      api.subscribeCell("r1", field, () => notified.push(field));
    }
    rendered.length = 0;
    setRows(rowsOf(3, "old")); // equal values, new objects
    act(() => void api.refresh());
    await settle();
    expect(rendered).toEqual([]);
    expect(notified).toEqual([]);

    setRows(rowsOf(3, "old").map((r) => (r.id === "r1" ? { ...r, name: "changed" } : r)));
    act(() => void api.refresh());
    await settle();
    expect(container.textContent).toContain("changed");
    expect(new Set(rendered)).toEqual(new Set(["r1"]));
    expect(notified).toEqual(["name"]);
  });

  it("does not run app renderers for rows that are still loading", async () => {
    const seen: (Row | undefined)[] = [];
    const overlay = {
      id: "name",
      renderCell: ({ row }: { row: Row }) => {
        seen.push(row);
        return row.name.toUpperCase();
      },
    } as unknown as ColumnOverlay<Row>;
    const { api, state, container } = setup([overlay]);
    await settle();
    let release = (): void => {};
    state.hold = new Promise((resolve) => (release = resolve));
    act(() => void api.toggleGroup(NORTH));
    await settle();
    expect(api.getSnapshot().rows.map((r) => r.kind)).toEqual([
      "group",
      "placeholder",
      "placeholder",
      "placeholder",
    ]);
    expect(seen).toEqual([]);
    release();
    await settle();
    expect(container.textContent).toContain("OLD 2");
    expect(seen).not.toContain(undefined);
  });
});
