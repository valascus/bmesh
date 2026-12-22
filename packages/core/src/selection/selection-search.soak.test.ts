/**
 * T-QS-19, random: what a selection reaches while the adapter runs a search of its own or has params
 * (P5 and P7-a together). The checks use the server's list and a record of the gestures, never the
 * selection's own description. `SOAK_SEEDS=from-to` and `SOAK_STEPS` widen it.
 */
import { describe, expect, it } from "vitest";
import type { Adapter } from "../adapter/adapter";
import type { FilterExpr } from "../adapter/query";
import { createFetchHarness } from "../fetch/fetch-determinism.harness";
import { Operator } from "../filtering/operators";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { querySurface } from "../query/query-surface";
import { toggleGroupSelection } from "./group-selection";
import { materialiseSelection } from "./materialise";
import { selectRange } from "./range-resolver";
import { scopedSelection } from "./selection-store";

declare const process: { readonly env: Record<string, string | undefined> };

interface Row {
  id: string;
  name: string;
  ccy: string;
  open: boolean;
}
const CCY = ["EUR", "GBP", "USD"];
const NAMES = ["acme", "bolt", "core", "acorn"];
const rows: readonly Row[] = Array.from({ length: 60 }, (_, i) => ({
  id: `r${i}`,
  name: `${NAMES[(i * 7) % 4]} ${i}`,
  ccy: CCY[(i * 5) % 3]!,
  open: i % 4 !== 0,
}));
const eq = (field: keyof Row, value: unknown): FilterExpr<Row> => ({
  kind: "predicate",
  predicate: { field: field as never, op: Operator.Eq, value },
});

/** A remote server with a search of its own, and a parameter that hides closed rows. */
const server = (): Adapter<Row> => {
  const inner = new InMemoryAdapter<Row>({
    rows,
    columns: [
      { id: "name", field: "name", type: "string" },
      { id: "ccy", field: "ccy", type: "string" },
      { id: "open", field: "open", type: "boolean" },
    ],
    getRowId: (row) => row.id,
  });
  return {
    capabilities: inner.capabilities,
    columns: inner.columns,
    getRows: (query, ctx) => {
      const children = [
        ...(query.filter ? [query.filter] : []),
        ...(query.params?.mode === "open" ? [eq("open", true)] : []),
      ];
      return inner.getRows(
        children.length > 0 ? { ...query, filter: { kind: "and", children } } : query,
        ctx,
      );
    },
    countSelection: (request) => inner.countSelection(request),
    matches: (request) => inner.matches(request),
  };
};

const random = (seed: number): (() => number) => {
  let a = seed * 0x9e3779b1;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const [from = 1, to = 24] = (process.env.SOAK_SEEDS ?? "").split("-").filter(Boolean).map(Number);
const STEPS = Number(process.env.SOAK_STEPS ?? 40);
const MODES = ["follow", "narrow", "clear", "clear-if-described"] as const;

const run = async (seed: number) => {
  const next = random(seed);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!;
  const h = createFetchHarness<Row>({
    adapter: server(),
    getRowId: (row) => row.id,
    querySurface: querySurface({ searchDebounceMs: 0 }),
    selection: scopedSelection({ onQueryChange: pick(MODES) }),
  });
  await h.settle();
  const { grid } = h;
  const log: string[] = [];
  /** Ids that a gesture on single rows, or a range, has ticked and nothing has unticked since. */
  const ticked = new Set<string>();
  let shown = { text: "", open: false, ccy: undefined as string | undefined };
  const seen = { hidden: 0, refused: 0, described: 0 };

  const steps: Record<string, () => unknown> = {
    search: () =>
      grid.setSearch((shown = { ...shown, text: pick(["", "ac", "acme", "bolt"]) }).text),
    params: () => {
      shown = { ...shown, open: !shown.open };
      grid.setParams(shown.open ? { mode: "open" } : {});
    },
    filter: () => {
      shown = { ...shown, ccy: pick([undefined, ...CCY]) };
      grid.setFilter(shown.ccy === undefined ? undefined : eq("ccy", shown.ccy));
    },
    groupBy: () => grid.setGroupBy(next() < 0.5 ? [] : [{ field: "ccy" }]),
    refresh: () => grid.refresh(),
    all: () => grid.selectAllMatching(),
    group: () => {
      const groups = grid.getSnapshot().rows.filter((row) => row.kind === "group");
      return groups.length > 0 ? toggleGroupSelection(grid, pick(groups).rowId) : undefined;
    },
    tick: () => {
      const id = pick(rows).id;
      ticked.add(id);
      grid.selectRows([id]);
    },
    untick: () => {
      const id = next() < 0.5 && ticked.size > 0 ? pick([...ticked]) : pick(rows).id;
      ticked.delete(id);
      grid.deselectRows([id]);
    },
    range: async () => {
      const loaded = grid.getLoadedRowIds();
      if (loaded.length === 0) return;
      await selectRange(grid, pick(loaded));
      for (const id of loaded) if (grid.getSelection().include.has(id)) ticked.add(id);
    },
    clear: () => {
      ticked.clear();
      grid.clearSelection();
    },
  };

  for (let i = 0; i < STEPS; i += 1) {
    const name = pick(Object.keys(steps));
    const said = (await steps[name]!()) as { ok?: boolean } | undefined;
    if (said?.ok === false) seen.refused += 1;
    log.push(`${name}${said?.ok === false ? "!" : ""} ${JSON.stringify(shown)}`);
    if (next() < 0.7) await h.settle();
    else continue;

    const why = `seed ${seed}: ${log.join(" · ")}`;
    const isHiding = shown.text !== "" || shown.open;
    const result = await materialiseSelection(grid, { limit: 1_000 });
    if (result.status !== "ready") throw new Error(`${result.status} ${why}`);
    const acted = result.rows.map((row) => row.id).sort();
    // The marks and the action agree, for every row on screen.
    const loaded = grid.getLoadedRowIds();
    const marked = loaded.filter((id) => grid.isRowSelected(id));
    expect(marked, why).toEqual(loaded.filter((id) => acted.includes(id)));
    const { value, precision } = grid.getSelectionCount();
    if (precision === "exact") expect(value, why).toBe(acted.length);
    // Without a gesture on it, a row is reached only through a select-all or a group of what is shown.
    const byGesture = acted.filter((id) => !ticked.has(id));
    if (isHiding) {
      seen.hidden += 1;
      expect(byGesture, why).toEqual([]);
    } else {
      if (byGesture.length > 0) seen.described += 1;
      const strange = byGesture.filter(
        (id) => shown.ccy !== undefined && rows.find((row) => row.id === id)!.ccy !== shown.ccy,
      );
      expect(strange, why).toEqual([]);
    }
  }
  h.destroy();
  return seen;
};

describe("T-QS-19 random gestures, searches and params", () => {
  it.each(Array.from({ length: Math.ceil((to - from + 1) / 6) }, (_, i) => from + i * 6))(
    "from seed %i an action reaches ticked rows only while something is hidden",
    async (first) => {
      const total = { hidden: 0, refused: 0, described: 0 };
      for (let seed = first; seed < Math.min(first + 6, to + 1); seed += 1) {
        const seen = await run(seed);
        for (const key of ["hidden", "refused", "described"] as const) total[key] += seen[key];
      }
      // Guards the test: each of the three cases came up.
      expect(Math.min(total.hidden, total.refused, total.described)).toBeGreaterThan(0);
    },
    60_000,
  );
});
