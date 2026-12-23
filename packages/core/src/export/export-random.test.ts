/**
 * Files and copied text against the rows of the server: whatever changes while they are made, they have
 * the rows of one state that the server was in, or there is no file. `BMESH_EXPORT_SEEDS=1-500` runs more.
 */
import { describe, expect, it } from "vitest";
import type { FilterExpr } from "../adapter/query";
import type { Patch } from "../live/patch";
import { Sel } from "../selection/sel";
import { materialiseSelection } from "../selection/materialise";
import { splitCopied, pastedCell } from "./copied-text";
import { CCYS, exportServer, gridOn, itemsOf, parseCsv, type Item } from "./export-server.harness";
import { readCells } from "./read-cells";

declare const process: { readonly env: Record<string, string | undefined> };
const [first = 1, last = 80] = (process.env.BMESH_EXPORT_SEEDS ?? "1-80").split("-").map(Number);

const randomOf = (seed: number) => {
  let state = seed * 2_654_435_761;
  const next = (): number => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  const below = (n: number): number => Math.floor(next() * n);
  return { next, below, pick: <T>(list: readonly T[]): T => list[below(list.length)]! };
};
type Random = ReturnType<typeof randomOf>;

const PAYEES = [
  "=1+1",
  "-5",
  'say "hi"',
  '"',
  "a\tb",
  "a\r\nb",
  "'-x",
  "''=y",
  " padded ",
  "",
  "Ünï",
  "'",
];
const by = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

interface View {
  readonly ccy: string | undefined;
  readonly sort:
    | { readonly field: "payee" | "amount"; readonly direction: "asc" | "desc" }
    | undefined;
  readonly isGrouped: boolean;
}
/** What the view lists, worked out without the grid or its adapter. */
const listOf = (rows: readonly Item[], { ccy, sort, isGrouped }: View): Item[] => {
  const sign = sort?.direction === "desc" ? -1 : 1;
  const value = (row: Item) => (sort?.field === "amount" ? Number(row.amount) : row.payee);
  const compare = (a: Item, b: Item): number => {
    if (!sort) return 0;
    const [x, y] = [value(a), value(b)];
    // No value comes last in both directions.
    if ((x === "") !== (y === "")) return x === "" ? 1 : -1;
    return x < y ? -sign : x > y ? sign : by(a.id, b.id);
  };
  return rows
    .filter((row) => ccy === undefined || row.ccy === ccy)
    .map((row, i) => ({ row, i }))
    .sort(
      (a, b) =>
        (isGrouped ? by(a.row.status, b.row.status) : 0) || compare(a.row, b.row) || a.i - b.i,
    )
    .map(({ row }) => row);
};
const FIELDS = ["id", "payee", "amount", "ccy", "status", "booked"] as const;
const guarded = (field: string, value: string): string =>
  field !== "amount" && /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;

/** Changes the server, and mostly says so; false when it does not. */
const change = (
  server: ReturnType<typeof exportServer>,
  { below, next, pick }: Random,
  n: number,
) => {
  const rows = server.rows();
  const index = below(rows.length);
  const row = rows[index]!;
  const patches: Patch<Item>[] = [];
  const kind = below(6);
  if (kind <= 2) {
    const field = pick(["payee", "amount", "booked"] as const);
    const value =
      field === "amount"
        ? `${below(9_000) - 4_500}.5`
        : field === "payee"
          ? pick(PAYEES)
          : "2027-01-01";
    server.set(rows.map((r) => (r === row ? { ...r, [field]: value } : r)));
    patches.push({ kind: "cell-update", rowId: row.id, field, value, previousValue: row[field] });
  } else if (kind === 3) {
    server.set(rows.filter((r) => r !== row));
    patches.push({ kind: "row-delete", rowId: row.id, row, index });
  } else if (kind === 4) {
    const added = { ...row, id: `n${n}` };
    server.set([...rows.slice(0, index), added, ...rows.slice(index)]);
    patches.push({ kind: "row-insert", rowId: added.id, row: added, index });
  } else {
    const rest = rows.filter((r) => r !== row);
    const to = below(rest.length + 1);
    server.set([...rest.slice(0, to), row, ...rest.slice(to)]);
    patches.push({
      kind: "row-move",
      rowId: row.id,
      row,
      fromIndex: index,
      toIndex: to,
    } as Patch<Item>);
  }
  // A value that nobody tells cannot be noticed; a place can.
  const isTold = kind <= 2 || next() < 0.7;
  if (isTold) server.tell(patches);
  return isTold;
};

const scenario = async (seed: number) => {
  const random = randomOf(seed);
  const { below, next, pick } = random;
  const states: Item[][] = [];
  let busy = 0;
  let count = 0;
  const server = exportServer(
    itemsOf(150 + below(250)).map((row) => (next() < 0.3 ? { ...row, payee: pick(PAYEES) } : row)),
    {
      pagination: next() < 0.25 ? "cursor" : "offset",
      capabilities: next() < 0.5 ? { maxPageSize: 20 + below(60) } : {},
      afterRead() {
        if (busy > 0 && next() < 0.5) {
          busy -= 1;
          // Nobody can tell that a row that was read has gone since without a word (ADR-0024): what
          // changes after that would be mixed with it, so nothing does.
          if (!change(server, random, (count += 1))) busy = 0;
          states.push(server.rows());
        }
      },
    },
  );
  const view: View = {
    ccy: next() < 0.4 ? pick(CCYS) : undefined,
    sort:
      next() < 0.6
        ? { field: pick(["payee", "amount"] as const), direction: pick(["asc", "desc"] as const) }
        : undefined,
    isGrouped: next() < 0.3,
  };
  const { grid, drain } = await gridOn(server, {}, 30 + below(100));
  if (view.ccy) {
    const filter: FilterExpr<Item> = {
      kind: "predicate",
      predicate: { field: "ccy", op: "eq", value: view.ccy },
    };
    grid.setFilter(filter);
  }
  if (view.sort) grid.setSort([view.sort]);
  if (view.isGrouped) grid.setGroupBy([{ field: "status" }]);
  await drain();
  return {
    ...random,
    server,
    grid,
    drain,
    view,
    states,
    /** From now on the server changes up to `n` times, between two answers. */
    start(n: number) {
      states.splice(0, states.length, server.rows());
      busy = n;
    },
  };
};

const seeds = Array.from({ length: last - first + 1 }, (_, i) => first + i);
/** In batches: a test for each seed would spend its time on reporting. */
const batches = Array.from({ length: Math.ceil(seeds.length / 20) }, (_, i) =>
  seeds.slice(i * 20, i * 20 + 20),
);

describe("T-EX-02, T-EX-07, T-EX-10 random files", () => {
  it.each(batches)("of one moment of the server, from seed %i", async (...batch) => {
    let files = 0;
    for (const seed of batch) {
      const { grid, view, states, start, below, next, drain } = await scenario(seed);
      const isSelection = next() < 0.4;
      let has: (row: Item) => boolean = () => true;
      if (isSelection) {
        grid.selectAllMatching();
        const out = new Set(Array.from({ length: below(5) }, () => `r${below(100)}`));
        grid.deselectRows([...out]);
        // A row that is not in the view is no exception of it.
        has = (row) => grid.getSelection().exclude.has(row.id) === false;
        await drain();
      }
      start(below(4));
      const result = await grid.exportData({
        format: "csv",
        scope: isSelection ? "selection" : "all-filtered",
      });
      if (!result.ok) {
        expect(result.error.message, `seed ${seed}`).toMatch(/rows changed|outdated cursor/);
        expect(states.length, `seed ${seed}: nothing changed`).toBeGreaterThan(1);
        continue;
      }
      files += 1;
      const { content, rowCount } = result.value;
      const table = parseCsv(content as string).slice(1);
      const expected = states.map((rows) =>
        listOf(rows, view)
          .filter(has)
          .map((row) => FIELDS.map((field) => guarded(field, row[field]))),
      );
      expect(rowCount, `seed ${seed}`).toBe(table.length);
      const text = JSON.stringify(table);
      const isState = expected.some((state) => JSON.stringify(state) === text);
      if (!isState) expect(table, `seed ${seed}: no state of the server`).toEqual(expected.at(-1));
    }
    // It is no way out to refuse.
    expect(files).toBeGreaterThan(batch.length * 0.7);
  });
});

describe("T-EX-01, T-EX-07 random ranges", () => {
  it.each(batches)(
    "have the rows between their corners, and are read back unchanged, from seed %i",
    async (...batch) => {
      let copies = 0;
      for (const seed of batch) {
        const { grid, view, server, below, drain, start, states } = await scenario(seed);
        // Two loaded rows with a gap in between: the list is scrolled from the first one to the other.
        const rowsOf = () =>
          grid.getSnapshot().rows.flatMap((row) => (row.kind === "data" ? [row.rowId] : []));
        if (view.isGrouped) {
          grid.expandAllGroups();
          await drain();
        }
        const from = rowsOf()[below(10)];
        grid.setViewport({ scrollTop: 32 * below(300) });
        await drain();
        const to = rowsOf().at(-1 - below(3));
        if (from === undefined || to === undefined) continue;
        const range = {
          anchor: { rowId: from, columnId: "booked" },
          focus: { rowId: to, columnId: "payee" },
        };
        start(below(2));
        const result = await readCells(grid, range);
        if (result.status !== "ready") {
          expect(result.status === "error" && result.error.kind, `seed ${seed}`).toMatch(
            /adapter|not-found/,
          );
          expect(
            states.length > 1 || (result.status === "error" && result.error.kind === "not-found"),
          ).toBe(true);
          continue;
        }
        copies += 1;
        const cells = splitCopied(result.text, true).map((row) => row.map(pastedCell));
        expect(cells.length, `seed ${seed}`).toBe(result.rows);
        if (states.length > 1) continue; // the rows of the gesture: the list has changed since
        const list = listOf(server.rows(), view);
        const places = [from, to]
          .map((id) => list.findIndex((row) => row.id === id))
          .sort((a, b) => a - b);
        expect(cells, `seed ${seed}`).toEqual(
          list
            .slice(places[0], places[1]! + 1)
            .map((row) => FIELDS.slice(1).map((field) => row[field])),
        );
      }
      expect(copies).toBeGreaterThan(batch.length * 0.6);
    },
  );
});

it("T-EX-07 a selection for a file has the rows that an action gets", async () => {
  for (const seed of seeds.slice(0, 20)) {
    const { grid, below, next, drain } = await scenario(seed);
    if (next() < 0.5) grid.selectAllMatching();
    for (let i = below(6); i > 0; i -= 1) {
      const ids = [`r${below(140)}`];
      if (next() < 0.5) grid.selectRows(ids);
      else grid.deselectRows(ids);
    }
    await drain();
    const action = await materialiseSelection(grid, { limit: 10_000 });
    const file = await grid.exportData({ format: "csv", scope: "selection" });
    if (Sel.toFilter(grid.getSelection()).kind === "false") {
      expect(!file.ok && file.error.message, `seed ${seed}`).toBe("No row is selected.");
      continue;
    }
    if (action.status !== "ready" || !file.ok) throw new Error(`seed ${seed}`);
    const ids = parseCsv(file.value.content as string)
      .slice(1)
      .map(([id]) => id);
    expect([...ids].sort(), `seed ${seed}`).toEqual(action.rows.map(({ id }) => id).sort());
  }
});
