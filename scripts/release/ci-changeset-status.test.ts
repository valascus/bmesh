import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const repoRoot = join(import.meta.dirname, "..", "..");
const ci = readFileSync(join(repoRoot, ".github", "workflows", "ci.yml"), "utf8");

describe("ci workflow", () => {
  it("runs a changeset status dry-run against the base branch", () => {
    expect(ci).toContain("changeset status");
    expect(ci).toContain("--since=origin/main");
  });
});
