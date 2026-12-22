/**
 * T-VM-20: lists that are longer than what a JavaScript call takes as arguments (about 120,000): a
 * spread into `push` or `Math.min` throws a RangeError then.
 */
import { expect, it } from "vitest";
import { createGrid } from "../grid/create-grid";
import { materialiseSelection } from "../selection/materialise";
import { scopedSelection } from "../selection/selection-store";
import { InMemoryAdapter } from "./in-memory-adapter";

interface Row {
  id: string;
  team: string;
  amount: number;
}
const COUNT = 300_000;
const adapterOf = (rows: readonly Row[]) =>
  new InMemoryAdapter<Row>({
    rows,
    columns: [
      { id: "team", field: "team", type: "string" },
      { id: "amount", field: "amount", type: "number" },
    ],
    getRowId: (row) => row.id,
  });
const many = (): Row[] =>
  Array.from({ length: COUNT }, (_, i) => ({ id: `r${i}`, team: "one", amount: i - 5 }));

it("T-VM-20 the smallest and the largest value per dimension in a group with 300,000 rows", async () => {
  const answer = await adapterOf(many()).getRows({
    range: { kind: "offset", offset: 0, limit: 10 },
    groupBy: [{ field: "team" }],
    aggregations: [
      { field: "amount", function: "min", as: "least", by: "team" },
      { field: "amount", function: "max", as: "most", by: "team" },
    ],
  });
  if (!answer.ok || answer.value.kind !== "grouped") throw new Error("no groups");
  expect(answer.value.groups[0]!.aggregations).toMatchObject({
    least: [{ value: -5 }],
    most: [{ value: COUNT - 6 }],
  });
}, 60_000);

it("T-VM-20 an export of a group with 300,000 rows", async () => {
  const csv = await adapterOf(many()).exportRows({
    scope: "all-filtered",
    format: "csv",
    groupBy: [{ field: "team" }],
  });
  expect(csv.ok && csv.value.trim().split("\n")).toHaveLength(COUNT + 1);
}, 60_000);

it("T-VM-20 200,000 ticked rows that are gone are all pruned", async () => {
  const api = createGrid<Row>({
    adapter: adapterOf([{ id: "here", team: "one", amount: 1 }]),
    getRowId: (row) => row.id,
    selection: scopedSelection(),
  });
  api.selectRows(["here", ...Array.from({ length: 200_000 }, (_, i) => `gone${i}`)]);
  let pruned = 0;
  api.events.selectionPruned.subscribe(({ ids }) => void (pruned += ids.length));
  const result = await materialiseSelection(api, { limit: 10 });
  expect(result).toMatchObject({ status: "ready", rows: [{ id: "here" }] });
  expect(pruned).toBe(200_000);
  api.destroy();
}, 60_000);
