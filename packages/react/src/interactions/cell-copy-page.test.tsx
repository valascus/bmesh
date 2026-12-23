/** T-EX-14, T-EX-05: what a copy has from the page (review of P8-d1). */
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  createGrid,
  InMemoryAdapter,
  scopedSelection,
  type ColumnDef,
  type CopyCellsResult,
  type GridApi,
} from "@bmesh/core";
import { BMeshParts } from "../components/parts";
import { initGridOptions } from "../hooks/grid-options";
import { settleReal } from "../hooks/test-adapters";
import { cellCopy } from "./cell-copy";

interface Row {
  id: string;
  payee: string;
  amount: string;
}
const columns: ColumnDef<Row>[] = [
  { id: "id", field: "id", type: "string", header: "Reference" },
  { id: "payee", field: "payee", type: "string" },
  { id: "amount", field: "amount", type: "currency", currency: "GBP" } as never,
  { id: "variance", type: "custom", header: "Variance", copyValue: (r) => r.amount },
  { id: "note", field: "payee", type: "string", header: "Note" },
];
const written: string[] = [];
const original = Object.getOwnPropertyDescriptor(Navigator.prototype, "clipboard");
afterEach(() => {
  cleanup();
  written.length = 0;
  if (original) Object.defineProperty(Navigator.prototype, "clipboard", original);
  else Reflect.deleteProperty(Navigator.prototype, "clipboard");
});
const mount = async (withCopier = true, rows?: Row[]) => {
  Object.defineProperty(Navigator.prototype, "clipboard", {
    configurable: true,
    get: () => ({ writeText: async (t: string) => void written.push(t) }),
  });
  const results: CopyCellsResult[] = [];
  const api: GridApi<Row> = createGrid<Row>({
    adapter: new InMemoryAdapter<Row>({
      rows:
        rows ?? [0, 1, 2].map((i) => ({ id: `r${i}`, payee: `P${i}`, amount: `-${1234.567 + i}` })),
      columns,
      getRowId: (r) => r.id,
    }),
    getRowId: (r) => r.id,
    enabled: false,
    selection: scopedSelection(),
    initialViewport: { containerHeight: 320 },
    ...(withCopier && { copier: cellCopy({ onCopy: (r) => void results.push(r) }) }),
  });
  initGridOptions(api, { announcer: () => {} });
  const view = render(
    <BMeshParts.Root api={api}>
      <BMeshParts.Grid aria-label="Items">
        <BMeshParts.Header />
        <BMeshParts.Body />
      </BMeshParts.Grid>
    </BMeshParts.Root>,
  );
  await act(async () => {
    api.start();
    await settleReal();
  });
  return { api, view, results };
};
const range = (api: GridApi<Row>, from: string, to: string) =>
  act(() => {
    api.focusCell("r1", to);
    api.setCellRanges([
      { anchor: { rowId: "r1", columnId: from }, focus: { rowId: "r1", columnId: to } },
    ]);
  });

describe("T-EX-14 copy, the page side", () => {
  it("a column with a copyValue of its own is copied", async () => {
    const { api, results } = await mount();
    range(api, "amount", "note");
    await act(async () => void (await api.copyCells!()));
    expect(written).toEqual(["-1235.567\t-1235.567\tP1"]);
    expect(results[0]!.cells).toBe(3);
  });
  it("Ctrl+C on a header copies nothing, by the copy event either", async () => {
    const { api, view } = await mount();
    act(() => void api.focusCell("r1", "payee"));
    const header = view.container.querySelector<HTMLElement>('[role="columnheader"]')!;
    await act(async () => {
      header.focus();
      const passed = fireEvent.keyDown(header, { key: "c", ctrlKey: true });
      if (passed) fireEvent.copy(header);
      await settleReal();
    });
    expect(written).toEqual([]);
  });
  it("without the option it is the text on screen, rounded as the screen is", async () => {
    const { api, view } = await mount(false);
    act(() => void api.focusCell("r1", "amount"));
    const cell = view.container.querySelector<HTMLElement>('[role="grid"] [tabindex="0"]')!;
    await act(async () => {
      fireEvent.keyDown(cell, { key: "c", ctrlKey: true });
      await settleReal();
    });
    expect(written).toEqual(["-£1,235.57"]); // the real amount is -1235.567
  });
});
