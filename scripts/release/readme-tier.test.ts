import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { listPublishablePackages } from "./list-publishable-packages.ts";

const repoRoot = join(import.meta.dirname, "..", "..");

const TIER_TERMS = [
  "Required neutral",
  "Optional UI default",
  "Optional adapter",
  "Optional integration",
];

describe("README tier framing", () => {
  it("every shipped package README declares a tier and an install snippet", () => {
    for (const pkg of listPublishablePackages()) {
      const text = readFileSync(join(pkg.dir, "README.md"), "utf8");
      expect(text, `${pkg.name} README must name its tier`).toEqual(
        expect.stringMatching(new RegExp(TIER_TERMS.join("|"))),
      );
      expect(text, `${pkg.name} README must include an install snippet`).toContain(pkg.name);
      expect(text).not.toContain("Phase 0 contains only the package skeleton");
    }
  });

  it("root README groups required-neutral vs optional-battery", () => {
    const root = readFileSync(join(repoRoot, "README.md"), "utf8");
    expect(root).toContain("Required, neutral core");
    expect(root).toContain("Optional");
    expect(root).not.toContain("@hbfs-grid/adapter-devextreme`"); // no bare-name renamed-away package
  });
});
