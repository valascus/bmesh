import { expect, it } from "vitest";
import { createGrid } from "../grid/create-grid";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { scopedSelection } from "./selection-store";

it("T-SL-08 a listener of the publication reads the count that the grid says afterwards", async () => {
  const rows = Array.from({ length: 50 }, (_, i) => ({ id: `${i}` }));
  const getRowId = (row: { id: string }) => row.id;
  const adapter = new InMemoryAdapter({
    rows,
    columns: [{ id: "id", field: "id", type: "string" }],
    getRowId,
  });
  const grid = createGrid({ adapter, getRowId, selection: scopedSelection() });
  grid.start();
  await new Promise((resolve) => setTimeout(resolve, 50));
  const heard: unknown[] = [];
  grid.subscribe(() => heard.push(grid.getSelectionCount()));
  grid.selectAllMatching();
  grid.deselectRows(["2"]);
  grid.selectRows(["2"]);
  expect(heard).toEqual([
    { value: 50, precision: "exact" },
    { value: 49, precision: "exact" },
    { value: 50, precision: "exact" },
  ]);
  grid.destroy();
});
