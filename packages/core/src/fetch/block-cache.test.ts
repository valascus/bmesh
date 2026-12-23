import type { PathKey } from "../group-tree/path-key";
import { describe, expect, it } from "vitest";
import { gridError } from "../adapter/errors";
import {
  DEFAULT_BLOCK_CACHE_POLICY,
  blockIndexOf,
  blockRange,
  blocksForWindow,
  createBlockCache,
  keepAliveSet,
  prefetchBlocks,
  resolveBlockCachePolicy,
  type Block,
  type BlockKey,
} from "./block-cache";

const path = (key: string): PathKey => key as PathKey;

interface Row {
  readonly id: string;
  readonly v: number;
}

const BS = 10;
const rowsFor = (blockIndex: number, tag = "r", size = BS): Row[] =>
  Array.from({ length: size }, (_, i) => ({ id: `${tag}${blockIndex * size + i}`, v: 0 }));
const k = (blockIndex: number, queryKey = "q1", scope: BlockKey["scope"] = "root"): BlockKey => ({
  queryKey,
  scope,
  blockIndex,
});

const makeCache = (maxBlocks = 3, retained: (id: string) => boolean = () => false) => {
  const evicted: Block<Row>[] = [];
  const cache = createBlockCache<Row>({
    policy: { maxBlocks },
    retained,
    getRowId: (r) => r.id,
    onEvict: (b) => evicted.push(b),
  });
  const load = (key: BlockKey, epoch = 1, tag = "r"): void => {
    expect(cache.request(key, epoch)).toBe(true);
    expect(cache.resolve(key, epoch, rowsFor(key.blockIndex, tag))).toBe("applied");
  };
  return { cache, evicted, load };
};

describe("block cache policy", () => {
  it("has the §7.3 defaults", () => {
    expect(DEFAULT_BLOCK_CACHE_POLICY).toEqual({
      blockSize: 50,
      maxBlocks: 100,
      overscanRows: 10,
      prefetchBlocks: 1,
      keepAliveBlocks: 1,
      flingVelocity: 2000,
      settleMs: 80,
      maxConcurrent: 4,
    });
  });

  it("resolves a partial policy and validates blockSize against maxRowsPerRequest", () => {
    const r = resolveBlockCachePolicy({ maxBlocks: 20 }, { maxRowsPerRequest: 500 });
    expect(r.ok && r.value).toMatchObject({ blockSize: 50, maxBlocks: 20 });
    expect(resolveBlockCachePolicy(undefined).ok).toBe(true);
    const bad = resolveBlockCachePolicy({ blockSize: 30 }, { maxRowsPerRequest: 100 });
    expect(!bad.ok && bad.error.kind).toBe("validation");
    const tooBig = resolveBlockCachePolicy({ blockSize: 50 }, { maxRowsPerRequest: 25 });
    expect(!tooBig.ok && tooBig.error.kind).toBe("validation");
    const zero = resolveBlockCachePolicy({ maxBlocks: 0 });
    expect(!zero.ok && zero.error.kind).toBe("validation");
    const frac = resolveBlockCachePolicy({ overscanRows: 1.5 });
    expect(!frac.ok && frac.error.kind).toBe("validation");
  });
});

describe("block math", () => {
  it("T-BC-01 alignment and the window → blocks mapping", () => {
    expect(blockIndexOf(0, 50)).toBe(0);
    expect(blockIndexOf(49, 50)).toBe(0);
    expect(blockIndexOf(50, 50)).toBe(1);
    expect(blockIndexOf(10_049, 50)).toBe(200);
    expect(blockRange(3, 50)).toEqual({ start: 150, end: 200 });
    expect(blockRange(3, 50, 170)).toEqual({ start: 150, end: 170 });
    expect(blockRange(5, 50, 170)).toEqual({ start: 170, end: 170 });

    // Window rows 95..140 with 10 overscan → rows 85..150 → blocks 1, 2, 3 at size 50.
    expect(blocksForWindow({ first: 95, last: 140, overscanRows: 10, blockSize: 50 })).toEqual([
      1, 2, 3,
    ]);
    // Overscan clipped at 0 and at totalCount.
    expect(blocksForWindow({ first: 0, last: 20, overscanRows: 10, blockSize: 50 })).toEqual([0]);
    expect(
      blocksForWindow({ first: 180, last: 199, overscanRows: 10, blockSize: 50, totalCount: 195 }),
    ).toEqual([3]);
    // A jump to a far offset maps only to the target blocks (no gap fill).
    expect(
      blocksForWindow({ first: 90_000, last: 90_030, overscanRows: 10, blockSize: 50 }),
    ).toEqual([1799, 1800]);
    expect(
      blocksForWindow({ first: 0, last: 10, overscanRows: 10, blockSize: 50, totalCount: 0 }),
    ).toEqual([]);

    expect(prefetchBlocks([4, 5], "down", 1)).toEqual([6]);
    expect(prefetchBlocks([4, 5], "up", 2)).toEqual([3, 2]);
    expect(prefetchBlocks([0, 1], "up", 1)).toEqual([]);
    expect(prefetchBlocks([8, 9], "down", 1, 10)).toEqual([]);
    expect(prefetchBlocks([4, 5], "none", 1)).toEqual([]);

    expect(keepAliveSet([4, 5], 1)).toEqual([3, 4, 5, 6]);
    expect(keepAliveSet([0], 2, 2)).toEqual([0, 1]);
  });
});

describe("createBlockCache", () => {
  it("T-BC-02 pin plus LRU touch order", () => {
    const { cache, evicted, load } = makeCache(3);
    load(k(0));
    load(k(1));
    load(k(2));
    cache.touch([k(1), k(0)]); // recency: 2 < 1 < 0
    cache.pin([k(2)]);
    load(k(3));
    expect(cache.evict().map((b) => b.key.blockIndex)).toEqual([1]);
    expect(evicted.map((b) => b.key.blockIndex)).toEqual([1]);
    expect(cache.stateOf(k(1))).toBe("missing");
    expect(cache.stateOf(k(2))).toBe("ready"); // pinned, though least recent

    cache.pin([]);
    cache.touch([k(3)]);
    load(k(4));
    // Least recent now: 2, then 0.
    expect(cache.evict().map((b) => b.key.blockIndex)).toEqual([2]);
    expect(cache.getCounters()).toMatchObject({ resident: 3, evicted: 2 });
  });

  it("duplicate rule: loading at the same epoch or ready is not re-fetched (D-3)", () => {
    const { cache } = makeCache(10);
    expect(cache.request(k(0), 1)).toBe(true);
    expect(cache.request(k(0), 1)).toBe(false); // in flight, same epoch
    expect(cache.resolve(k(0), 1, rowsFor(0))).toBe("applied");
    expect(cache.request(k(0), 1)).toBe(false); // ready, not stale
    expect(cache.request(k(0), 2)).toBe(false); // ready regardless of epoch

    cache.markAllStale("q1");
    expect(cache.request(k(0), 2)).toBe(true); // stale → revalidate
    expect(cache.get(k(0))?.rows).toHaveLength(BS); // rows kept while revalidating

    expect(cache.request(k(1), 1)).toBe(true);
    expect(cache.reject(k(1), 1, gridError("network", "boom"))).toBe("applied");
    expect(cache.stateOf(k(1))).toBe("error");
    expect(cache.request(k(1), 1)).toBe(true); // error → retry is not a duplicate
  });

  it("refetchAfterEviction counts a request for a previously evicted block (E-20)", () => {
    const { cache, load } = makeCache(1);
    load(k(0));
    load(k(1));
    cache.touch([k(1)]);
    expect(cache.evict().map((b) => b.key.blockIndex)).toEqual([0]);
    expect(cache.request(k(0), 1)).toBe(true);
    expect(cache.getCounters().refetchAfterEviction).toBe(1);
    expect(cache.request(k(5), 1)).toBe(true);
    expect(cache.getCounters().refetchAfterEviction).toBe(1);
  });

  it("T-BC-05 stale-dropped on a query change (pure part)", () => {
    const { cache, load } = makeCache(10);
    load(k(0, "q1"));
    expect(cache.request(k(1, "q1"), 1)).toBe(true);
    expect(cache.request(k(0, "q2"), 1)).toBe(true); // q2 becomes current
    expect(cache.currentKey()).toBe("q2");
    expect(cache.stateOf(k(1, "q1"))).toBe("missing"); // in-flight old block dropped
    expect(cache.resolve(k(1, "q1"), 1, rowsFor(1))).toBe("stale-dropped");
    expect(cache.reject(k(1, "q1"), 1, gridError("network", "x"))).toBe("stale-dropped");
    expect(cache.blocks("q1").map((b) => b.key.blockIndex)).toEqual([0]); // lastGood only
    expect(cache.getCounters().staleDropped).toBe(2);
  });

  it("markScopeStale revalidates one scope only (E-41 row moved between groups)", () => {
    const { cache, load } = makeCache(10);
    load(k(0, "q1", path("g:a")));
    load(k(0, "q1", path("g:b")));
    cache.markScopeStale("q1", path("g:a"));
    expect(cache.stateOf(k(0, "q1", path("g:a")))).toBe("stale");
    expect(cache.stateOf(k(0, "q1", path("g:b")))).toBe("ready");
    expect(cache.request(k(0, "q1", path("g:a")), 2)).toBe(true);
    expect(cache.request(k(0, "q1", path("g:b")), 2)).toBe(false);
  });

  it("T-BC-06 epoch drop after refresh", () => {
    const { cache, load } = makeCache(10);
    // In flight, then refresh marks everything stale: the old response drops.
    expect(cache.request(k(0), 1)).toBe(true);
    cache.markAllStale("q1");
    expect(cache.resolve(k(0), 1, rowsFor(0))).toBe("stale-dropped");
    expect(cache.stateOf(k(0))).toBe("missing");

    // Revalidating with rows: a newer epoch supersedes the older in-flight one.
    load(k(1), 1);
    cache.markAllStale("q1");
    expect(cache.stateOf(k(1))).toBe("stale");
    expect(cache.request(k(1), 2)).toBe(true);
    expect(cache.request(k(1), 3)).toBe(true); // a second refresh bumps again
    expect(cache.resolve(k(1), 2, rowsFor(1, "old"))).toBe("stale-dropped");
    expect(cache.request(k(1), 2)).toBe(false); // older epoch than in flight
    expect(cache.resolve(k(1), 3, rowsFor(1, "new"))).toBe("applied");
    expect(cache.get(k(1))?.rows[0]?.id).toBe("new10");
    expect(cache.get(k(1))?.epoch).toBe(3);
  });

  it("abort is not an error (INV-14) and errors stay in their block (INV-15)", () => {
    const { cache, load } = makeCache(10);
    expect(cache.request(k(0), 1)).toBe(true);
    expect(cache.abort(k(0))).toBe(true);
    expect(cache.stateOf(k(0))).toBe("missing");
    expect(cache.abort(k(0))).toBe(false);
    expect(cache.resolve(k(0), 1, rowsFor(0))).toBe("stale-dropped");

    load(k(1));
    cache.markAllStale("q1");
    expect(cache.request(k(1), 2)).toBe(true);
    expect(cache.abort(k(1))).toBe(true);
    expect(cache.stateOf(k(1))).toBe("stale"); // revalidation aborted: rows kept

    expect(cache.request(k(2), 1)).toBe(true);
    expect(cache.reject(k(2), 1, gridError("aborted", "scroll-away"))).toBe("aborted");
    expect(cache.stateOf(k(2))).toBe("missing");

    load(k(3));
    expect(cache.request(k(4), 1)).toBe(true);
    const timeout = { ...gridError("timeout", "slow"), retryable: true };
    expect(cache.reject(k(4), 1, timeout)).toBe("applied");
    expect(cache.get(k(4))?.error).toEqual(timeout);
    expect(cache.stateOf(k(3))).toBe("ready");
    expect(cache.getCounters()).toMatchObject({ error: 1, stale: 1, loading: 0 });
  });

  it("T-BC-08 eviction safety: never evicts focused, open, editing, draft or keep-on-top rows", () => {
    const retainedIds = new Set(["r5", "r15", "r25", "r35", "r45"]); // focused, open, editing, draft, keep-on-top
    const { cache, load } = makeCache(2, (id) => retainedIds.has(id));
    for (let i = 0; i < 8; i += 1) load(k(i));
    cache.pin([k(7)]);
    const evicted = cache.evict().map((b) => b.key.blockIndex);
    expect(evicted).toEqual([5, 6]);
    for (const id of retainedIds) expect(cache.locate(id)).toHaveLength(1);
    // Over maxBlocks only because everything left is retained or pinned.
    expect(cache.getCounters().resident).toBe(6);
    expect(cache.evict()).toEqual([]);

    retainedIds.delete("r5");
    expect(cache.evict().map((b) => b.key.blockIndex)).toEqual([0]);
    expect(cache.locate("r5")).toEqual([]);
  });

  it("evicts across all scopes and never evicts a loading block", () => {
    const { cache, load } = makeCache(2);
    load(k(0, "q1", "root"));
    load(k(0, "q1", path("GBP")));
    load(k(0, "q1", "children:r3"));
    expect(cache.request(k(1, "q1"), 1)).toBe(true);
    expect(cache.evict().map((b) => b.key.scope)).toEqual(["root"]);
    expect(cache.getCounters()).toMatchObject({ resident: 2, loading: 1 });
  });

  it("lastGood swap: the previous key is displayed until the first new block resolves", () => {
    const { cache, load } = makeCache(10);
    load(k(0, "q1"));
    load(k(1, "q1"));
    expect(cache.displayKey()).toBe("q1");
    cache.setQueryKey("q2");
    expect(cache.displayKey()).toBe("q1");
    expect(cache.request(k(0, "q2"), 1)).toBe(true);
    expect(cache.reject(k(0, "q2"), 1, gridError("network", "x"))).toBe("applied");
    expect(cache.displayKey()).toBe("q1"); // an error does not replace lastGood (E-19)

    // A third key before q2 lands keeps q1 (q2 had nothing to show).
    cache.setQueryKey("q3");
    expect(cache.blocks("q2")).toEqual([]);
    expect(cache.displayKey()).toBe("q1");
    expect(cache.locate("r0")).toHaveLength(1);

    expect(cache.request(k(0, "q3"), 1)).toBe(true);
    expect(cache.resolve(k(0, "q3"), 1, rowsFor(0, "n"))).toBe("applied");
    expect(cache.displayKey()).toBe("q3");
    expect(cache.blocks("q1")).toEqual([]);
    expect(cache.locate("r0")).toEqual([]);
    expect(cache.locate("n0")).toHaveLength(1);

    cache.clear();
    expect(cache.displayKey()).toBe("q3");
    expect(cache.getCounters().resident).toBe(0);
  });

  it("patch map: locate in O(1), writeRow in place with a version bump", () => {
    const { cache, load } = makeCache(1);
    load(k(0));
    // The same row id in two scopes (a held row whose sort key changed, E-152).
    expect(cache.request(k(0, "q1", path("GBP")), 1)).toBe(true);
    cache.resolve(k(0, "q1", path("GBP")), 1, [{ id: "r3", v: 0 }]);
    const locs = cache.locate("r3");
    expect(locs.map((l) => [l.block.key.scope, l.index])).toEqual([
      ["root", 3],
      [path("GBP"), 0],
    ]);
    const before = locs.map((l) => l.block.version);
    expect(cache.writeRow("r3", { id: "r3", v: 9 })).toBe(true);
    expect(cache.get(k(0))?.rows[3]).toEqual({ id: "r3", v: 9 });
    expect(cache.locate("r3").map((l) => l.block.version)).toEqual(before.map((v) => v + 1));
    expect(cache.writeRow("nope", { id: "nope", v: 1 })).toBe(false);
    // Another row has the new id. A free one takes the place, in every copy.
    expect(cache.writeRow("r3", { id: "r4", v: 1 })).toBe(false);
    expect(cache.writeRow("r3", { id: "other", v: 1 })).toBe(true);
    expect(cache.locate("r3")).toEqual([]);
    expect(cache.locate("other").map((l) => l.block.ids[l.index])).toEqual(["other", "other"]);
    expect(cache.writeRow("other", { id: "r3", v: 9 })).toBe(true);

    // Maintained on resolve (revalidation replaces rows), evict and clear.
    cache.markAllStale("q1");
    expect(cache.request(k(0), 2)).toBe(true);
    cache.resolve(k(0), 2, [{ id: "x1", v: 0 }]);
    expect(cache.locate("r0")).toEqual([]);
    expect(cache.locate("x1")).toHaveLength(1);
    cache.touch([k(0)]);
    cache.evict(); // maxBlocks 1: GBP block goes
    expect(cache.locate("r3")).toEqual([]);
    cache.clear("q1");
    expect(cache.locate("x1")).toEqual([]);
  });

  it("property: random sequences respect maxBlocks and never evict pinned or retained rows", () => {
    let seed = 0x2f6e2b1;
    const rand = (n: number): number => {
      seed = (Math.imul(seed, 1_103_515_245) + 12_345) & 0x7fffffff;
      return (seed >>> 8) % n;
    };
    const scopes = ["root", path("GBP"), "children:r7"] as const;
    let totalEvicted = 0;
    let totalProtectedOverflow = 0;
    for (let run = 0; run < 40; run += 1) {
      const maxBlocks = 1 + rand(6);
      const retainedIds = new Set<string>();
      const { cache } = createAndTrack(maxBlocks, (id) => retainedIds.has(id));
      const inFlight: { key: BlockKey; epoch: number }[] = [];
      let epoch = 1;
      let pinned: BlockKey[] = [];
      for (let step = 0; step < 300; step += 1) {
        const key = k(rand(12), "q1", scopes[rand(scopes.length)]);
        switch (rand(8)) {
          case 0:
          case 1:
            if (cache.request(key, epoch)) inFlight.push({ key, epoch });
            break;
          case 2:
          case 3: {
            const f = inFlight.splice(rand(inFlight.length + 1), 1)[0];
            if (f) cache.resolve(f.key, f.epoch, rowsFor(f.key.blockIndex, f.key.scope));
            break;
          }
          case 4:
            cache.touch([key]);
            break;
          case 5:
            pinned = Array.from({ length: rand(3) }, () => k(rand(12), "q1", scopes[rand(3)]));
            cache.pin(pinned);
            break;
          case 6:
            retainedIds.clear();
            for (let i = 0; i < rand(3); i += 1) {
              retainedIds.add(`${scopes[rand(3)]}${rand(12) * BS + rand(BS)}`);
            }
            break;
          default:
            if (rand(10) === 0) {
              epoch += 1;
              cache.markAllStale("q1");
            } else {
              cache.abort(key);
            }
        }
        const resident = cache
          .blocks("q1")
          .filter((b) => b.state !== "loading" || b.rows.length > 0);
        const protectedIds = new Set(
          resident
            .filter((b) => cache.isPinned(b.key) || b.rows.some((r) => retainedIds.has(r.id)))
            .map((b) => `${b.key.scope}/${b.key.blockIndex}`),
        );
        const evicted = cache.evict();
        totalEvicted += evicted.length;
        for (const b of evicted) {
          expect(protectedIds.has(`${b.key.scope}/${b.key.blockIndex}`)).toBe(false);
          expect(b.rows.some((r) => retainedIds.has(r.id))).toBe(false);
        }
        const after = cache.blocks("q1").filter((b) => b.state !== "loading" || b.rows.length > 0);
        expect(cache.getCounters().resident).toBe(after.length);
        if (after.length > maxBlocks) {
          totalProtectedOverflow += 1;
          for (const b of after) {
            const kept =
              cache.isPinned(b.key) ||
              b.state === "loading" ||
              b.rows.some((r) => retainedIds.has(r.id));
            expect(kept).toBe(true);
          }
        }
        for (const id of retainedIds) {
          const wasResident = resident.some((b) => b.rows.some((r) => r.id === id));
          if (wasResident) expect(cache.locate(id).length).toBeGreaterThan(0);
        }
      }
    }
    // The sequences really exercise eviction and the protected-overflow path.
    expect(totalEvicted).toBeGreaterThan(100);
    expect(totalProtectedOverflow).toBeGreaterThan(0);
  });
});

const createAndTrack = (maxBlocks: number, retained: (id: string) => boolean) =>
  makeCache(maxBlocks, retained);
