import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BUNDLE_CAPS } from "./budgets.ts";
import {
  checkBundles,
  entryGzipBytes,
  LEGACY_P0_BASELINE,
  type BundleSizes,
} from "./check-bundle.ts";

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

  it("T-BN-07 keeps the legacy whole-dist report limits", () => {
    expect(LEGACY_P0_BASELINE.coreGzipBytes).toBeGreaterThan(1_000);
    expect(LEGACY_P0_BASELINE.reactGzipBytes).toBeGreaterThan(1_000);
  });
});

interface BundleBaselineV2 {
  schema: number;
  commit: string;
  aTypicalGzipBytes: number;
  bCoreOnlyGzipBytes: number;
  canaryReactGzipBytes: number;
  canaryCoreGzipBytes: number;
}
type Allowance = Record<"aTypicalGzipBytes" | "bCoreOnlyGzipBytes", number>;
interface Allowances {
  caps: Record<keyof typeof BUNDLE_CAPS, number>;
  p4ExitTargets: Allowance;
  baselineAt: Allowance;
  phases: Record<string, Allowance & { onRelease?: Allowance }>;
}

const readJson = <T>(name: string): T =>
  JSON.parse(readFileSync(new URL(name, import.meta.url), "utf8")) as T;

describe("PF-BUNDLE v2 baseline and allowances (R-NFR-07)", () => {
  const baseline = readJson<BundleBaselineV2>("./bundle-baseline.json");
  const allowances = readJson<Allowances>("./bundle-allowances.json");

  it("records a schema 2 consumer-bundle baseline at a commit", () => {
    expect(baseline.schema).toBe(2);
    expect(baseline.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(baseline.aTypicalGzipBytes).toBeGreaterThan(baseline.bCoreOnlyGzipBytes);
    expect(baseline.bCoreOnlyGzipBytes).toBeGreaterThan(1_000);
  });

  it("the caps in the allowance table are the R-NFR-07 caps and match budgets.ts", () => {
    expect(allowances.caps).toEqual(BUNDLE_CAPS);
    expect(BUNDLE_CAPS.bCoreOnlyGzipBytes).toBe(60 * 1024);
    expect(BUNDLE_CAPS.aTypicalGzipBytes).toBe(110 * 1024);
    expect(BUNDLE_CAPS.canaryReactGzipBytes).toBe(3.5 * 1024);
    expect(BUNDLE_CAPS.canaryCoreGzipBytes).toBe(0.5 * 1024);
  });

  it("the baseline already sits under the caps (the gate is never off)", () => {
    expect(baseline.aTypicalGzipBytes).toBeLessThanOrEqual(BUNDLE_CAPS.aTypicalGzipBytes);
    expect(baseline.bCoreOnlyGzipBytes).toBeLessThanOrEqual(BUNDLE_CAPS.bCoreOnlyGzipBytes);
  });

  // Retired by the one re-record the council authorised at P4 exit (r4).
  it("the interim baseline only moves down until P4 exit", () => {
    expect(baseline.aTypicalGzipBytes).toBeLessThanOrEqual(allowances.baselineAt.aTypicalGzipBytes);
    expect(baseline.bCoreOnlyGzipBytes).toBeLessThanOrEqual(
      allowances.baselineAt.bCoreOnlyGzipBytes,
    );
  });

  it("declares an allowance for each phase P3..P9, at most 4 KB on (a), P5 9.4 KB (council r5)", () => {
    expect(Object.keys(allowances.phases)).toEqual(["P3", "P4", "P5", "P6", "P7", "P8", "P9"]);
    for (const [phase, { onRelease, ...now }] of Object.entries(allowances.phases)) {
      const most = phase === "P5" ? 9.4 : 4;
      for (const allowance of [now, onRelease ?? now]) {
        expect(allowance.aTypicalGzipBytes, phase).toBeLessThanOrEqual(most * 1024);
        expect(allowance.bCoreOnlyGzipBytes, phase).toBeLessThanOrEqual(
          allowance.aTypicalGzipBytes,
        );
      }
    }
  });

  it("baseline + the allowances stays under the caps", () => {
    const sum = (key: "aTypicalGzipBytes" | "bCoreOnlyGzipBytes"): number =>
      Object.values(allowances.phases).reduce((total, phase) => total + phase[key], 0);
    expect(baseline.aTypicalGzipBytes + sum("aTypicalGzipBytes")).toBeLessThan(
      BUNDLE_CAPS.aTypicalGzipBytes,
    );
    expect(baseline.bCoreOnlyGzipBytes + sum("bCoreOnlyGzipBytes")).toBeLessThan(
      BUNDLE_CAPS.bCoreOnlyGzipBytes,
    );
  });

  it("the P4-exit targets plus the allowances still held back stay within the caps", () => {
    for (const key of ["aTypicalGzipBytes", "bCoreOnlyGzipBytes"] as const) {
      const held = Object.values(allowances.phases).reduce(
        (total, phase) => total + (phase.onRelease?.[key] ?? 0),
        0,
      );
      expect(allowances.p4ExitTargets[key] + held, key).toBeLessThanOrEqual(BUNDLE_CAPS[key]);
    }
  });
});
