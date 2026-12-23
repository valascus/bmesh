/**
 * T-ED-30: the arithmetic of held rows, against two plain arrays: the list on screen and the one of the
 * server. Every step of the server goes to both, and a page of the one is made of the other.
 * `BMESH_HELD_RUNS` sets the number of sequences.
 */
import { describe, expect, it } from "vitest";
import { ok, type LivePatch, type OffsetRange } from "@bmesh/core";
import { createHeldRows, type HeldRows } from "./held-rows";

interface Row {
  readonly id: string;
}
const RUNS = Number(process.env.BMESH_HELD_RUNS ?? 2_000);

const random = (seed: number): ((below: number) => number) => {
  let state = seed * 2654435761;
  return (below) => {
    state = Math.imul(state ^ (state >>> 15), state | 1) + 0x6d2b79f5;
    return ((state ^ (state >>> 14)) >>> 0) % below;
  };
};
const apply = (list: string[], patch: LivePatch<Row>): void => {
  if (patch.kind === "row-insert") list.splice(patch.index, 0, patch.rowId);
  if (patch.kind === "row-delete") list.splice(patch.index, 1);
  if (patch.kind === "row-move" && list.includes(patch.rowId)) {
    // As core does it: the row is found by its id.
    list.splice(list.indexOf(patch.rowId), 1);
    list.splice(patch.toIndex, 0, patch.rowId);
  }
};
const makeList = (count: number): string[] => Array.from({ length: count }, (_, i) => `r${i}`);

const setup = (count: number) => {
  const screen = makeList(count);
  const server = makeList(count);
  const busy = new Set<string>();
  const unplaced = new Set<string>();
  const asked: OffsetRange[] = [];
  const pushed: LivePatch<Row>[] = [];
  const held: HeldRows<Row> = createHeldRows<Row>({
    api: { getRow: (id) => ({ id }) },
    push: (patches) => {
      pushed.push(...patches);
      for (const patch of patches) apply(screen, patch);
    },
    unplaced: () => unplaced,
    isBusy: (id) => busy.has(id),
    isOut: (id) => !server.includes(id),
    screen: () => [],
    sideOf: () => undefined,
    maxRows: () => Infinity,
    released: (ids) => ids.forEach((id) => unplaced.delete(id)),
  });
  const page = (offset: number, limit: number, isLanding = false, signal?: AbortSignal) =>
    held.page<string>(
      { kind: "offset", offset, limit },
      (id) => id,
      (id) => id,
      async (range) => {
        asked.push(range);
        const items = server.slice(range.offset, range.offset + range.limit);
        return ok({ items, count: server.length });
      },
      signal,
      isLanding,
    );
  return { screen, server, busy, unplaced, asked, pushed, held, page };
};
const itemsOf = async (answer: ReturnType<ReturnType<typeof setup>["page"]>) => {
  const result = await answer;
  return result.ok ? result.value : undefined;
};

describe("T-ED-30 held rows", () => {
  it("live: each step of the server is one of the list on screen, and a page of it is exact", async () => {
    for (let seed = 1; seed <= RUNS; seed += 1) {
      const next = random(seed);
      const { screen, server, busy, held, page } = setup(12);
      const log: string[] = [];
      for (let i = 0; i < 12; i += 1) {
        const kind = next(6);
        const at = next(server.length);
        const rowId = server[at]!;
        const isHeld = held.has(rowId);
        const row = { id: rowId };
        if (kind === 0) {
          const patch = { kind: "row-insert", rowId: `n${i}`, row, index: at } as const;
          apply(server, patch);
          apply(screen, held.step(patch));
        } else if (kind === 1 && server.length > 4) {
          const patch = { kind: "row-delete", rowId, row, index: at } as const;
          apply(server, patch);
          apply(screen, held.step(patch));
        } else if (kind === 2 || kind === 3) {
          const toIndex = next(server.length);
          const patch = { kind: "row-move", rowId, fromIndex: at, toIndex } as const;
          apply(server, patch);
          if (isHeld || kind === 3) held.hold(patch);
          else apply(screen, held.step(patch));
        } else if (kind === 4) {
          for (const id of server) if (next(2) === 0) busy.add(id);
          held.release();
          expect(server.filter((id) => held.has(id) && !busy.has(id))).toEqual([]);
          busy.clear();
        }
        log.push(`${kind} ${rowId}`);
        const why = `seed ${seed}: ${log.join()}`;
        // The rows that are not held are the same list.
        expect(
          screen.filter((id) => !held.has(id)),
          why,
        ).toEqual(server.filter((id) => !held.has(id)));
        const offset = next(server.length);
        const limit = 1 + next(6);
        const got = await itemsOf(page(offset, limit));
        expect(got, why).toEqual({
          items: screen.slice(offset, offset + limit),
          count: server.length,
        });
      }
      held.release(true);
      expect(screen, `seed ${seed}: ${log.join()}`).toEqual(server);
    }
  });

  it("without live patches: the loaded rows next to a page tell which rows it has", async () => {
    for (let seed = 1; seed <= RUNS; seed += 1) {
      const next = random(seed);
      const { screen, server, unplaced, held, page } = setup(24);
      const signal = new AbortController().signal;
      const loaded = new Set<number>();
      const load = async (block: number): Promise<void> => {
        loaded.add(block);
        const got = await itemsOf(page(block * 4, 4, true, signal));
        expect(got?.items, `seed ${seed} block ${block} of ${server.join()}`).toEqual(
          screen.slice(block * 4, block * 4 + 4),
        );
      };
      const first = next(6);
      await load(first);
      for (let i = 0; i < 3; i += 1) {
        // Saved rows are on screen. One may have left the filter.
        const blocks = [...loaded];
        const rowId = screen[blocks[next(blocks.length)]! * 4 + next(4)]!;
        const at = server.indexOf(rowId);
        if (at >= 0) server.splice(at, 1);
        if (at >= 0 && next(4) > 0) server.splice(next(server.length + 1), 0, rowId);
        unplaced.add(rowId);
        const beside = blocks
          .flatMap((block) => [block - 1, block + 1])
          .filter((block) => block >= 0 && block < 6 && !loaded.has(block));
        if (beside.length > 0) await load(beside[next(beside.length)]!);
        await load(blocks[next(blocks.length)]!); // read again: it is as it was
      }
      const all = await itemsOf(page(0, 40));
      expect(all?.count).toBe(screen.length);
      held.release();
      expect(unplaced.size).toBe(0);
      expect(await itemsOf(page(0, 40))).toEqual({ items: server, count: server.length });
    }
  });

  it("a page asks for no more than it needs, and for nothing else when no row is held", async () => {
    const { asked, held, page, server } = setup(40);
    await page(10, 5);
    held.hold({ kind: "row-move", rowId: "r2", fromIndex: 2, toIndex: 30 });
    server.splice(30, 0, ...server.splice(2, 1));
    await page(10, 5);
    await page(28, 5);
    await page(34, 5);
    expect(asked.map(({ offset, limit }) => [offset, limit])).toEqual([
      [10, 5],
      [9, 5],
      [27, 6], // r2 is in it, and left out
      [34, 5],
    ]);
  });

  it("nobody waits for a page that was aborted: it is not asked for again", async () => {
    const { asked, held, page } = setup(40);
    const controller = new AbortController();
    const waiting = page(10, 5, false, controller.signal);
    held.hold({ kind: "row-move", rowId: "r2", fromIndex: 2, toIndex: 30 });
    controller.abort();
    await waiting;
    expect(asked).toHaveLength(1);
    const kept = page(10, 5);
    held.hold({ kind: "row-move", rowId: "r3", fromIndex: 2, toIndex: 30 });
    await kept;
    expect(asked).toHaveLength(3);
  });

  it("a held row that is back in its place asks for nothing", () => {
    const { held, pushed } = setup(10);
    held.hold({ kind: "row-move", rowId: "r2", fromIndex: 2, toIndex: 7 });
    held.hold({ kind: "row-move", rowId: "r2", fromIndex: 7, toIndex: 2 });
    held.release();
    expect(pushed).toEqual([]);
  });
});
