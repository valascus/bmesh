/** The position log against a list model of its own: small lists, so that changes meet (T-LV-24). */
import { describe, expect, it } from "vitest";
import type { StructuralPatch } from "../grid/internal/seams";
import {
  growthOf,
  isMovedAway,
  originOf,
  toList,
  toServer,
  type LoggedChange,
} from "./position-log";

interface Row {
  id: string;
}
type Op = { k: "i"; at: number } | { k: "d"; at: number } | { k: "m"; at: number; to: number };
const run = (n: number, ops: readonly Op[], keepRow: boolean) => {
  const list = Array.from({ length: n }, (_, i): Row => ({ id: `r${i}` }));
  const server = list.slice();
  const log: LoggedChange<Row>[] = [];
  ops.forEach((op, i) => {
    let patch: StructuralPatch<Row>;
    if (op.k === "i") {
      const row = { id: `n${i}` };
      server.splice(op.at, 0, row);
      patch = { kind: "row-insert", rowId: row.id, row, index: op.at };
      log.push({ patch, issued: i });
    } else {
      const row = server[op.at]!;
      server.splice(op.at, 1);
      if (op.k === "m") server.splice(op.to, 0, row);
      patch =
        op.k === "d"
          ? { kind: "row-delete", rowId: row.id, row, index: op.at }
          : { kind: "row-move", rowId: row.id, fromIndex: op.at, toIndex: op.to };
      log.push({ patch, issued: i, ...(op.k === "m" && keepRow && { row }) });
    }
  });
  return { list, server, log };
};
/** Every op possible on a list of `n`. */
const opsOn = (n: number): Op[] => {
  const out: Op[] = [];
  for (let at = 0; at <= n; at += 1) out.push({ k: "i", at });
  for (let at = 0; at < n; at += 1) {
    out.push({ k: "d", at });
    for (let to = 0; to < n; to += 1) if (to !== at) out.push({ k: "m", at, to });
  }
  return out;
};
const grow = (n: number, op: Op) => n + (op.k === "i" ? 1 : op.k === "d" ? -1 : 0);
const check = (n: number, ops: readonly Op[], keepRow: boolean): number => {
  const { list, server, log } = run(n, ops, keepRow);
  if (server.length - growthOf(log) !== n) throw new Error("size");
  // What is at a place now: the row that the log put there, or the one from that place of the list.
  server.forEach((row, index) => {
    const origin = originOf(log, index);
    const id = typeof origin === "number" ? list[origin]?.id : origin;
    if (id !== row.id) throw new Error(JSON.stringify({ n, ops, index, id, want: row.id }));
  });
  let pages = 0;
  for (let from = 0; from < n; from += 1) {
    for (let to = from + 1; to <= n; to += 1) {
      for (const after of [false, true]) {
        const there = toServer(log, from, to, after);
        const page = toList(log, there.from, server.slice(there.from, there.to), (r) => r.id);
        const got = page?.items
          .slice(from - page.at, to - page.at)
          .map((r) => (isMovedAway(r) ? r.movedAway : r.id));
        const want = list.slice(from, to).map((r) => r.id);
        pages += 1;
        if (!page || page.at > from || JSON.stringify(got) !== JSON.stringify(want))
          throw new Error(JSON.stringify({ n, ops, from, to, after, there, got, want }));
      }
    }
  }
  return pages;
};
describe("position log against a list", () => {
  it("T-LV-24 every sequence of up to 3 changes on 4 rows, every page", () => {
    let pages = 0;
    let runs = 0;
    const walk = (n: number, ops: Op[], left: number): void => {
      if (ops.length > 0) {
        pages += check(4, ops, runs % 2 === 0);
        runs += 1;
      }
      if (left > 0) for (const op of opsOn(n)) walk(grow(n, op), [...ops, op], left - 1);
    };
    walk(4, [], 3);
    expect(runs).toBeGreaterThan(5_000);
    expect(pages).toBeGreaterThan(100_000);
  });
  it("T-LV-24 random sequences of up to 40 changes on 1 to 12 rows", () => {
    let seed = 987_654_321;
    const rnd = (n: number) => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 8) % n;
    for (let i = 0; i < 6_000; i += 1) {
      const n = 1 + rnd(12);
      let size = n;
      const ops: Op[] = [];
      for (let c = 1 + rnd(40); c > 0; c -= 1) {
        const all = opsOn(size);
        const op = all[rnd(all.length)]!;
        ops.push(op);
        size = grow(size, op);
      }
      check(n, ops, i % 2 === 0);
    }
  });
});
