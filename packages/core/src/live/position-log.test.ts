/** The log that places server pages in the list on screen, against a plain list (T-LV-24). */
import { describe, expect, it } from "vitest";
import { prng } from "../fetch/soak.harness";
import type { StructuralPatch } from "../grid/internal/seams";
import { firstPlaceOf, growthOf, isMovedAway, toList, toServer } from "./position-log";

interface Row {
  id: string;
}
const idOf = (row: Row): string => row.id;

/** `count` rows, and what a server does to them, change by change. */
const history = (seed: number, count: number, changes: number) => {
  const rand = prng(seed);
  const int = (n: number): number => Math.floor(rand() * n);
  const list: Row[] = Array.from({ length: count }, (_, i) => ({ id: `r${i}` }));
  const server = [...list];
  const log: { patch: StructuralPatch<Row>; issued: number }[] = [];
  for (let i = 0; i < changes; i += 1) {
    const kind = rand();
    if (kind < 0.4 || server.length === 0) {
      const index = int(server.length + 1);
      const row = { id: `new${i}` };
      server.splice(index, 0, row);
      log.push({ patch: { kind: "row-insert", rowId: row.id, row, index }, issued: i });
    } else if (kind < 0.7) {
      const index = int(server.length);
      const [row] = server.splice(index, 1) as [Row];
      log.push({ patch: { kind: "row-delete", rowId: row.id, row, index }, issued: i });
    } else {
      const fromIndex = int(server.length);
      const [row] = server.splice(fromIndex, 1) as [Row];
      const toIndex = int(server.length + 1);
      server.splice(toIndex, 0, row);
      log.push({ patch: { kind: "row-move", rowId: row.id, fromIndex, toIndex }, issued: i });
    }
  }
  return { list, server, log, int };
};

describe("position log", () => {
  it("T-LV-24 the size of the list is the size on the server less the log", () => {
    for (let seed = 1; seed <= 100; seed += 1) {
      const { list, server, log } = history(seed, 30, 20);
      expect(server.length - growthOf(log)).toBe(list.length);
    }
    const only = (kind: "row-insert" | "row-delete") => [
      { patch: { kind, rowId: "a", row: { id: "a" }, index: 0 }, issued: 1 },
    ];
    expect(growthOf(only("row-insert"))).toBe(1);
    expect(growthOf(only("row-delete"))).toBe(-1);
  });

  it("T-LV-24 any page of the list comes back whole from where the server has it", () => {
    for (let seed = 1; seed <= 400; seed += 1) {
      const { list, server, log, int } = history(seed, 40, 1 + (seed % 25));
      const from = int(40);
      const to = Math.min(40, from + 1 + int(12));
      for (const afterCursor of [false, true]) {
        const there = toServer(log, from, to, afterCursor);
        const page = toList(log, there.from, server.slice(there.from, there.to), idOf)!;
        expect(page.at).toBeLessThanOrEqual(from);
        const rows = page.items.slice(from - page.at, to - page.at);
        expect(rows.map((row) => (isMovedAway(row) ? row.movedAway : row.id))).toEqual(
          list.slice(from, to).map(idOf),
        );
      }
    }
  });

  it("T-LV-24 a page that does not have a row where the log puts it is refused", () => {
    const row = { id: "new" };
    const log = [
      { patch: { kind: "row-insert" as const, rowId: "new", row, index: 2 }, issued: 1 },
    ];
    const page = (...ids: string[]) => ids.map((id) => ({ id }));
    expect(toList(log, 0, page("r0", "r1", "new", "r2"), idOf)!.items).toEqual(
      page("r0", "r1", "r2"),
    );
    expect(toList(log, 0, page("r0", "r1", "r2", "r3"), idOf)).toBeUndefined();
    expect(firstPlaceOf(log[0]!)).toBe(2);
  });
});
