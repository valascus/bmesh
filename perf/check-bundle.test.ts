import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkBundles, entryGzipBytes, type BundleSizes } from "./check-bundle.ts";

const baseline: BundleSizes = { coreGzipBytes: 10_000, reactGzipBytes: 20_000 };

describe("T-BN-07 size-limit baselines", () => {
  it("T-BN-07 passes at the baseline and inside the allowed growth", () => {
    expect(checkBundles(baseline, baseline)).toEqual([]);
    expect(checkBundles({ coreGzipBytes: 11_500, reactGzipBytes: 22_000 }, baseline)).toEqual([]);
  });

  it("T-BN-07 fails when core grows more than 15%", () => {
    const problems = checkBundles({ coreGzipBytes: 11_501, reactGzipBytes: 20_000 }, baseline);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("coreGzipBytes");
  });

  it("T-BN-07 fails when react grows more than 10%", () => {
    const problems = checkBundles({ coreGzipBytes: 10_000, reactGzipBytes: 22_001 }, baseline);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("reactGzipBytes");
  });

  it("T-BN-07 counts statically imported chunks of an entry", () => {
    const dir = mkdtempSync(join(tmpdir(), "bmesh-bundle-"));
    try {
      const chunk = "export const x = " + JSON.stringify("a".repeat(5_000) + Math.random()) + ";\n";
      writeFileSync(join(dir, "chunk.js"), chunk);
      writeFileSync(join(dir, "index.js"), 'import { x } from "./chunk.js";\nexport { x };\n');
      const withChunk = entryGzipBytes(join(dir, "index.js"));
      writeFileSync(join(dir, "alone.js"), "export const x = 1;\n");
      expect(withChunk).toBeGreaterThan(entryGzipBytes(join(dir, "alone.js")));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("T-BN-07 has a recorded baseline for core and react", () => {
    const recorded = JSON.parse(
      readFileSync(new URL("./bundle-baseline.json", import.meta.url), "utf8"),
    ) as Partial<BundleSizes>;
    expect(recorded.coreGzipBytes).toBeGreaterThan(1_000);
    expect(recorded.reactGzipBytes).toBeGreaterThan(1_000);
  });
});
