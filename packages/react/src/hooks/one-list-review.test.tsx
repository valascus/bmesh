// @vitest-environment happy-dom
/** Review of item 7: what an app had before it. The render tests pass on cb46fb89; the computed column and the types are new. */
import {
  computeColumns,
  createGrid,
  InMemoryAdapter,
  querySurface,
  type ColumnDef,
} from "@bmesh/core";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineColumns } from "../columns/define-columns";
import { BMesh } from "../components/bmesh";
import { selectionColumn } from "../selection/selection-column";
import type { ReactColumnOverlay } from "../types/react-column-overlay";
import { settleReal } from "./test-adapters";
import { stubViewportSize, type ViewportStub } from "./test-viewport";
import { useGridApi } from "./use-grid-api";
import { useLocalRows } from "./use-local-rows";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

interface Row {
  id: string;
  name: string;
  size: number;
}
type Overlays = readonly ReactColumnOverlay<Row>[];
const getRowId = (row: Row) => row.id;
const NAME: ColumnDef<Row> = { id: "name", field: "name", type: "string" };
const SIZE: ColumnDef<Row> = { id: "size", field: "size", type: "number" };
const enumOf = (...values: string[]): ColumnDef<Row> => ({
  id: "name",
  field: "name",
  type: "enum",
  values,
});
const sourceOf = (mark: string, columns: readonly ColumnDef<Row>[] = [NAME, SIZE]) =>
  new InMemoryAdapter<Row>({ rows: [{ id: "1", name: mark, size: 1 }], columns, getRowId });

let stub: ViewportStub;
beforeEach(() => {
  stub = stubViewportSize();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  cleanup();
  stub.restore();
  vi.restoreAllMocks();
});
const settle = () => act(async () => settleReal(60));
const cell = (column = "name") =>
  document.querySelector(`[data-bmesh-row-id="1"] [data-bmesh-column-id="${column}"]`)?.textContent;
const Grid = ({ adapter, list }: { adapter: InMemoryAdapter<Row>; list: Overlays }) => {
  const api = useGridApi<Row>({ adapter, getRowId, columns: list });
  return <BMesh api={api} aria-label="Rows" />;
};

describe("another source comes: its rows show, whatever is wrong with the overlays", () => {
  // As a page passes a list that it made of its definitions: not a literal, so the types allow it.
  const withValues = { id: "name", header: "Name", values: ["old"] };

  it.each<[string, InMemoryAdapter<Row>, Overlays, InMemoryAdapter<Row>, Overlays]>([
    [
      "the overlay repeats `values`, and the next adapter has one more",
      sourceOf("old", [enumOf("old"), SIZE]),
      [withValues],
      sourceOf("new", [enumOf("old", "new"), SIZE]),
      [withValues],
    ],
    [
      "the new overlays name a column that is in neither",
      sourceOf("old"),
      [{ id: "name", header: "Name" }],
      sourceOf("new"),
      [
        { id: "name", header: "Name" },
        { id: "gone", header: "Gone" },
      ],
    ],
  ])("%s", async (_, before, first, after, second) => {
    const page = render(<Grid adapter={before} list={first} />);
    await settle();
    expect(cell()).toBe("old");
    page.rerender(<Grid adapter={after} list={second} />);
    await settle();
    expect(cell()).toBe("new");
  });
});

describe("a page that showed its rows still does", () => {
  const more = (extra: object): Overlays => [{ id: "size", ...extra }];
  it.each<[string, readonly ColumnDef<Row>[], Overlays]>([
    ["`valueGetter` beside a field, in the adapter", [{ ...NAME, valueGetter: () => 1 }, SIZE], []],
    ["`valueGetter` in an overlay", [NAME, SIZE], [{ id: "name", valueGetter: () => 1 }]],
    ["another `currency` in an overlay", [NAME, SIZE], more({ currency: "EUR" })],
    ["another `editable` in an overlay", [NAME, SIZE], more({ editable: true })],
  ])("%s", async (_, columns, list) => {
    expect(() => render(<Grid adapter={sourceOf("old", columns)} list={list} />)).not.toThrow();
    await settle();
    expect(cell()).toBe("old");
  });
});

it("row `actions` in the overlay of a data column do not take the place of its value", async () => {
  const actions = [{ id: "go", label: "Go", scope: "row" as const, onClick: () => undefined }];
  render(<Grid adapter={sourceOf("old")} list={[{ id: "name", actions }]} />);
  await settle();
  expect(cell()).toBe("old");
});

it("one list with a computed column: its expression can be changed, as with two lists", () => {
  const net: ColumnDef<Row> = {
    id: "net",
    type: "custom",
    valueGetter: (row) => row.size,
    source: { kind: "computed", expression: "size" },
  };
  const columns = [NAME, net];
  const changed = (overlays: Overlays) => {
    const adapter = new InMemoryAdapter<Row>({
      rows: [],
      columns,
      getRowId,
      computedColumns: computeColumns(() => 7),
    });
    const grid = createGrid<Row>({
      adapter,
      getRowId,
      columns: overlays,
      querySurface: querySurface(),
    });
    const result = grid.setComputedColumns([
      { id: "net", expression: "size * 2", dataType: "number" },
    ]);
    grid.destroy();
    return result;
  };
  expect(changed([{ id: "net", header: "Net" }])).toMatchObject({ ok: true });
  expect(changed(columns)).toMatchObject({ ok: true });
});

/** Types: these fail in `bun run typecheck`. */
export const Documented = ({ rows }: { rows: readonly Row[] }) => {
  const columns = defineColumns<Row>([{ field: "name", type: "string" }]);
  const adapter = useLocalRows({ rows, columns, getRowId });
  // As in columns.md, "One list of columns".
  return <BMesh adapter={adapter} columns={[selectionColumn(), ...columns]} getRowId={getRowId} />;
};
export const ofAnyRow = <T extends Row>() => defineColumns<T>([{ field: "name", type: "string" }]);
