import { test, type CDPSession, type Page } from "@playwright/test";

// Opt-in T-LC-06 diagnostic: `BMESH_HEAP_SNAPSHOT=1 bunx playwright test memory-snapshot`. Takes a
// heap snapshot after the warm-up and another after the measured cycles, then prints the node
// types/constructors whose retained self size grew most. Code-space growth (InstructionStream,
// TrustedByteArray, Code ...) is JIT tier-up; growth in `object:`/`closure:` rows is a real leak.
const WARMUP_CYCLES = Number(process.env.BMESH_HEAP_WARMUP ?? 300);
const CYCLES = Number(process.env.BMESH_HEAP_CYCLES ?? 200);

interface HeapSnapshot {
  snapshot: { meta: { node_fields: string[]; node_types: [string[]] } };
  nodes: number[];
  strings: string[];
}

const takeSnapshot = async (page: Page, cdp: CDPSession): Promise<Map<string, number[]>> => {
  await page.evaluate(() => {
    performance.clearMeasures();
    performance.clearMarks();
  });
  for (let i = 0; i < 3; i += 1) await cdp.send("HeapProfiler.collectGarbage");
  const chunks: string[] = [];
  const onChunk = (e: { chunk: string }) => chunks.push(e.chunk);
  cdp.on("HeapProfiler.addHeapSnapshotChunk", onChunk);
  await cdp.send("HeapProfiler.takeHeapSnapshot", { reportProgress: false });
  cdp.off("HeapProfiler.addHeapSnapshotChunk", onChunk);
  const snap = JSON.parse(chunks.join("")) as HeapSnapshot;
  const fields = snap.snapshot.meta.node_fields;
  const types = snap.snapshot.meta.node_types[0];
  const iType = fields.indexOf("type");
  const iName = fields.indexOf("name");
  const iSize = fields.indexOf("self_size");
  const byKey = new Map<string, number[]>();
  for (let i = 0; i < snap.nodes.length; i += fields.length) {
    const type = types[snap.nodes[i + iType]!]!;
    const name =
      type.includes("string") || type === "number" ? "" : snap.strings[snap.nodes[i + iName]!]!;
    const key = `${type}:${name.slice(0, 80)}`;
    const agg = byKey.get(key) ?? [0, 0];
    agg[0]! += 1;
    agg[1]! += snap.nodes[i + iSize]!;
    byKey.set(key, agg);
  }
  return byKey;
};

test.describe("@perf memory snapshot", () => {
  test.skip(({ browserName }) => browserName !== "chromium", "CDP heap APIs are Chromium-only");
  test.skip(!process.env.BMESH_HEAP_SNAPSHOT, "opt-in: set BMESH_HEAP_SNAPSHOT=1");

  test("T-LC-06 diagnostic: heap snapshot diff across mount/unmount cycles", async ({ page }) => {
    test.setTimeout(600_000);
    await page.goto("/?example=perf-memory");
    await page.waitForFunction(() => window.__bmeshPerfMemory !== undefined);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("HeapProfiler.enable");
    const run = (n: number) => page.evaluate((count) => window.__bmeshPerfMemory!.cycle(count), n);

    await run(WARMUP_CYCLES);
    const before = await takeSnapshot(page, cdp);
    await run(CYCLES);
    const after = await takeSnapshot(page, cdp);

    const rows = [...new Set([...before.keys(), ...after.keys()])].map((key) => {
      const [c0, s0] = before.get(key) ?? [0, 0];
      const [c1, s1] = after.get(key) ?? [0, 0];
      return { key, count: c1! - c0!, bytes: s1! - s0! };
    });
    rows.sort((a, b) => Math.abs(b.bytes) - Math.abs(a.bytes));
    const total = rows.reduce((sum, r) => sum + r.bytes, 0);
    console.log(
      `heap snapshot diff after ${CYCLES} cycles: ${(total / 1048576).toFixed(3)} MB self`,
    );
    for (const r of rows.slice(0, 30)) {
      console.log(`${String(r.bytes).padStart(9)} ${String(r.count).padStart(7)} ${r.key}`);
    }
  });
});
