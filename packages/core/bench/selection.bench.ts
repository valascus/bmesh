/**
 * T-BN-02 — PF-SELECTALL-1M (master plan §10.2): `Sel.selectAll` + `count` + `toFilter` over a
 * 1,000,000-row scope. Budget: ≤ 16 ms per iteration and O(1) memory. Run: `bun run bench`.
 *
 * The prior selection holds 100k ticked ids and a few group rules, so the bench also shows that
 * select-all does not walk them (it shares the empty maps).
 */
import { describe } from "vitest";
import { bench } from "../../../scripts/bench";
import { encodePathKey, Sel, type QueryScope, type ScopedSelection } from "@bmesh/core";

interface Row {
  id: string;
  currency: string;
  side: string;
  amount: number;
}

const TOTAL = 1_000_000;
const scope: QueryScope<Row> = {
  // No search: a select-all under one is refused (`QueryScope.search`), and the bench then has no number.
  filter: { kind: "predicate", predicate: { field: "amount", op: "gt", value: 0 } },
};

const prior = (): ScopedSelection<Row> => {
  let s = Sel.empty(scope, ["currency", "side"]);
  for (const currency of ["GBP", "EUR", "USD", "JPY"]) {
    const pathKey = encodePathKey([{ field: "currency", value: currency }]);
    s = Sel.setGroup(s, { pathKey, rowCount: TOTAL / 4, dataVersion: 1 }, "all");
  }
  const include = new Map(s.include);
  for (let i = 0; i < 100_000; i += 1) include.set(`row-${i}`, null);
  return { ...s, include };
};

describe("T-BN-02 PF-SELECTALL-1M", () => {
  const start = prior();
  let sink = 0;
  bench("selectAll + count + toFilter (1M rows)", () => {
    const all = Sel.selectAll(start);
    const counted = Sel.count(all, TOTAL, 1);
    const filter = Sel.toFilter(all);
    sink += counted.value + (filter.kind === "expr" ? 1 : 0);
    if (sink < 0) throw new Error("unreachable");
  });
});
