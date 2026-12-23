/** Review of council v2-budgets r9, Y2: `search` and `params` of a selection's scope are refused, never widened. */
import { describe, expect, it } from "vitest";
import { open } from "../fetch/soak.harness";
import { querySurface } from "../query/query-surface";
import { blockExport } from "../export/block-export";
import { materialiseSelection } from "./materialise";
import { Sel, unionSelections, type QueryScope, type Selection } from "./sel";
import { scopedSelection } from "./selection-store";

type Row = Record<string, unknown>;
const search = { text: "x", fields: ["region"], mode: "contains" } as const;
const all = (scope: QueryScope<Row>): Selection<Row> => Sel.selectAll(Sel.empty<Row>(scope, []));
const rows = Array.from({ length: 12 }, (_, i) => ({ region: `R${i % 3}` }));

describe("T-RV-40 a reserved scope", () => {
  for (const [name, scope] of Object.entries({
    search: { search },
    params: { params: { mode: 2 } },
  } as Record<string, QueryScope<Row>>)) {
    it(`${name}: no filter is made of it, also not in a union`, () => {
      const plain = all({});
      const some = Sel.fromIds<Row>(["a"]);
      expect(() => Sel.toFilter(all(scope))).toThrow(TypeError);
      for (const [a, b] of [
        [all(scope), plain],
        [plain, all(scope)],
        [all(scope), all(scope)],
        [all(scope), some],
        [all(scope), Sel.empty<Row>({}, [])],
      ] as const) {
        expect(unionSelections(a, b)).toEqual({ kind: "requires-materialisation" });
      }
      // A list of ids needs no scope.
      expect(Sel.toFilter({ ...some, scope }).kind).not.toBe("false");
    });

    it(`${name}: the grid refuses it, and nothing is selected, sent or thrown`, async () => {
      const g = await open(rows, { groupBy: ["region"], select: {} }, {
        selection: scopedSelection(),
        exporter: blockExport(),
        querySurface: querySurface(),
      } as never);
      expect(g.grid.setSelection(all(scope) as never).ok).toBe(false);
      expect(g.grid.getSelectionCount().value).toBe(0);
      const state = g.grid.getState();
      const saved = { ...state, selection: Sel.serialize(all(scope)) };
      g.grid.applyState(saved as never);
      await g.clock.run(3_000);
      expect(g.grid.getSelectionCount().value).toBe(0);
      expect(await materialiseSelection(g.grid, { limit: 100 })).not.toMatchObject({
        rows: expect.arrayContaining([expect.anything()]),
      });
    });
  }

  it("a select-all does not outlive params or a search, under any policy", async () => {
    for (const onQueryChange of ["follow", "narrow", "clear", "clear-if-described"] as const) {
      for (const act of ["params", "search"] as const) {
        const g = await open(rows, { groupBy: ["region"], select: {} }, {
          selection: scopedSelection({ onQueryChange }),
          querySurface: querySurface(),
        } as never);
        g.grid.selectAllMatching();
        await g.clock.run(200);
        const done = act === "params" ? g.grid.setParams({ mode: 2 }) : g.grid.setSearch("R1");
        await g.clock.run(3_000);
        if (!done.ok) continue;
        const { selection } = g.grid.getSnapshot();
        const filter = Sel.toFilter(selection);
        // Not a filter for every row while the view has fewer.
        const isWidened =
          filter.kind === "expr" && JSON.stringify(filter.expr) === '{"kind":"and","children":[]}';
        expect({ onQueryChange, act, isWidened }).toEqual({ onQueryChange, act, isWidened: false });
      }
    }
  });
});
