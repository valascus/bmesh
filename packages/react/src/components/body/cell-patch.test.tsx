// @vitest-environment happy-dom
/**
 * What a live patch of one field writes. A cell patch asks for the cells of its field and those that a
 * function of the app computes, so everything else that can depend on another field is here.
 */
import { act, cleanup, render } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  InMemoryAdapter,
  type ColumnDef,
  type GridApi,
  type Patch,
  type PatchObserver,
} from "@bmesh/core";
import { useGridApi, type UseGridApiOptions } from "../../hooks/use-grid-api";
import type { ReactColumnOverlay } from "../../types/react-column-overlay";
import { BMesh } from "../bmesh";
import { stubLayout } from "../soak.harness";
import { createHostCellWriter } from "./row-cells";

interface Row {
  id: string;
  a: number;
  b: number;
}
const rows: Row[] = Array.from({ length: 4 }, (_, i) => ({ id: `r${i}`, a: i, b: 10 }));
const getRowId = (row: Row): string => row.id;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
let restoreLayout: () => void;
beforeAll(() => void (restoreLayout = stubLayout()));
afterAll(() => restoreLayout());
afterEach(cleanup);

const mount = async (
  columns: readonly ColumnDef<Row>[],
  options: Partial<UseGridApiOptions<Row>> = {},
) => {
  let observer!: PatchObserver<Row>;
  const adapter = Object.assign(new InMemoryAdapter<Row>({ rows, columns, getRowId }), {
    subscribe: (next: PatchObserver<Row>) => ((observer = next), () => {}),
  });
  let api!: GridApi<Row>;
  const Example = () => {
    api = useGridApi<Row>({ adapter, getRowId, ...options });
    return <BMesh api={api} />;
  };
  const view = render(<Example />);
  await act(() => sleep(100));
  const row = () => view.container.querySelector('[data-bmesh-row-id="r1"]')!;
  const cell = (id: string) => row().querySelector<HTMLElement>(`[data-bmesh-column-id="${id}"]`)!;
  return {
    api: () => api,
    row,
    cell,
    push: (...patches: Patch<Row>[]) =>
      act(async () => {
        observer.onPatches!(patches);
        await sleep(50);
      }),
  };
};
const patchA = (value: number): Patch<Row> => ({
  kind: "cell-update",
  rowId: "r1",
  field: "a",
  value,
  previousValue: 1,
});
const A = { id: "a", field: "a", type: "number" } as const;
const B = { id: "b", field: "b", type: "number" } as const;

describe("a cell patch and the cells that depend on another field", () => {
  it("writes each column of the field, and the field wins over a valueGetter beside it", async () => {
    const both = { id: "both", field: "a", type: "number", valueGetter: () => 77 } as const;
    const grid = await mount([A, { ...A, id: "again" }, both]);
    expect(grid.cell("both").textContent).toBe("1");
    await grid.push(patchA(5));
    expect(["a", "again", "both"].map((id) => grid.cell(id).textContent)).toEqual(["5", "5", "5"]);
  });

  it("writes a column that computes its value, with a source, without a field, or with an undefined one", async () => {
    const sum = { type: "number", valueGetter: (row: Row) => row.a + row.b } as const;
    const grid = await mount([
      A,
      { ...sum, id: "sum" },
      { ...sum, id: "computed", source: { kind: "computed", expression: "a + b" } },
      // What an app gets that spreads an optional field: `getColumnValue` takes the getter.
      { ...sum, id: "loose", field: undefined },
    ] as unknown as ColumnDef<Row>[]);
    await grid.push(patchA(5));
    const texts = ["sum", "computed", "loose"].map((id) => grid.cell(id).textContent);
    expect(texts).toEqual(["15", "15", "15"]);
  });

  it("writes what an overlay makes of the row: formatValue, and a custom column's valueGetter", async () => {
    const columns: ReactColumnOverlay<Row>[] = [
      { id: "b", formatValue: (value, row) => `${String(value)}/${row.a}` },
      { id: "own", type: "custom", valueGetter: (row) => row.a * 2, formatValue: String },
    ];
    const grid = await mount([A, B], { columns });
    await grid.push(patchA(5));
    expect(grid.cell("b").textContent).toBe("10/5");
    expect(grid.cell("own").textContent).toBe("10");
  });

  it("derives the classes, styles and renderers of another column, and those of the row", async () => {
    const columns: ReactColumnOverlay<Row>[] = [
      {
        id: "b",
        cellClassName: (_value, row) => (row.a > 3 ? "big" : undefined),
        cellClassRules: { rule: (_value, row) => row.a > 3 },
        cellStyle: (_value, row) => ({ opacity: row.a > 3 ? 0.5 : 1 }),
      },
      {
        id: "shown",
        type: "custom",
        valueGetter: () => "",
        renderCell: ({ row }) => <i>{row.a}</i>,
      },
    ];
    const grid = await mount([A, B], {
      columns,
      rowClassName: (row) => (row.a > 3 ? "row-big" : undefined),
    });
    const format = () => {
      const { classList, style } = grid.cell("b");
      return [classList.contains("big"), classList.contains("rule"), style.opacity];
    };
    expect(format()).toEqual([false, false, "1"]);
    await grid.push(patchA(5));
    expect(format()).toEqual([true, true, "0.5"]);
    expect(grid.cell("b").textContent).toBe("10");
    expect(grid.cell("shown").textContent).toBe("5");
    expect(grid.row().closest(".row-big") ?? grid.row().querySelector(".row-big")).not.toBeNull();
  });

  it("shows both a row patch and a cell patch of one frame, in either order", async () => {
    const rowPatch = (row: Row): Patch<Row> => ({
      kind: "row-update",
      rowId: "r1",
      row,
      previousRow: rows[1]!,
    });
    const grid = await mount([A, B]);
    const texts = () => ["a", "b"].map((id) => grid.cell(id).textContent);
    await grid.push(rowPatch({ id: "r1", a: 2, b: 20 }), patchA(5));
    expect(texts()).toEqual(["5", "20"]);
    await grid.push(patchA(6), rowPatch({ id: "r1", a: 7, b: 30 }));
    expect(texts()).toEqual(["7", "30"]);
    // A row patch that is wrong about what was there before still writes the whole row.
    const next = { id: "r1", a: 8, b: 40 };
    await grid.push({ kind: "row-update", rowId: "r1", row: next, previousRow: next });
    expect(texts()).toEqual(["8", "40"]);
  });

  it("writes every cell in new words, before and after a patch", async () => {
    const grid = await mount([A, B]);
    await grid.push(patchA(1234.5));
    expect(grid.cell("a").textContent).toBe("1,234.5");
    act(() => void grid.api().setLocale("de-DE"));
    expect(grid.cell("a").textContent).toBe("1.234,5");
    await grid.push(patchA(2234.5));
    expect(grid.cell("a").textContent).toBe("2.234,5");
  });

  it("takes over an element that held another row, and keeps what an editor put beside the text", () => {
    let text = "x";
    const api = {
      getFormattedCellValue: (rowId: string) => `${rowId}:${text}`,
      getLastChange: () => undefined,
    } as unknown as GridApi<unknown>;
    const row = document.createElement("div");
    row.innerHTML = '<div data-bmesh-column-id="a" data-bmesh-host-text=""></div>';
    const cell = row.firstElementChild!;
    const first = createHostCellWriter(api, "r1", row);
    first.sync();
    first.dispose();
    const second = createHostCellWriter(api, "r2", row);
    second.sync();
    expect(cell.textContent).toBe("r2:x");
    const mark = document.createElement("div"); // as cell-surface.ts of @bmesh/editing does
    cell.append(mark);
    const write = vi.spyOn(cell.firstChild as Text, "nodeValue", "set");
    second.update();
    expect(write).not.toHaveBeenCalled();
    text = "y";
    second.update();
    expect(cell.firstChild!.nodeValue).toBe("r2:y");
    expect(cell.lastChild).toBe(mark);
  });
});
