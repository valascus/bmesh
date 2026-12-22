/** For the tests of the selection chrome: 40 rows in two groups, on a server that may not count them. */
import { act } from "@testing-library/react";
import {
  createGrid,
  InMemoryAdapter,
  scopedSelection,
  type Adapter,
  type GridApi,
} from "@bmesh/core";

export interface Row {
  id: string;
  ccy: string;
}
export const makeAdapter = (counted = true): Adapter<Row> => {
  const inner = new InMemoryAdapter<Row>({
    rows: Array.from({ length: 40 }, (_, i) => ({ id: `r${i}`, ccy: i % 2 ? "EUR" : "GBP" })),
    columns: [
      { id: "id", field: "id", type: "string" },
      { id: "ccy", field: "ccy", type: "string" },
    ],
    getRowId: (r) => r.id,
  });
  return {
    capabilities: inner.capabilities,
    columns: inner.columns,
    // Without `countSelection`, and (E-67) without the counts of the groups.
    getRows: async (q, ctx) => {
      const answer = await inner.getRows(q, ctx);
      if (counted || !answer.ok || answer.value.kind !== "grouped") return answer;
      const groups = answer.value.groups.map((g) => ({ ...g, rowCount: undefined as never }));
      return { ok: true, value: { ...answer.value, groups } };
    },
  };
};
export const getRowId = (r: Row) => r.id;
export const settle = (ms = 60) => act(() => new Promise((r) => setTimeout(r, ms)));
export const makeGrid = (adapter: Adapter<Row>): GridApi<Row> =>
  createGrid<Row>({
    adapter,
    getRowId,
    selection: scopedSelection(),
    initialState: { groupBy: [{ field: "ccy" }] } as never,
  });
