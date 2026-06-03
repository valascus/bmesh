import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const repoRoot = join(import.meta.dirname, "..", "..");
const read = (rel: string): string => readFileSync(join(repoRoot, rel), "utf8");

describe("governance files", () => {
  it("CONTRIBUTING describes the install -> test -> changeset flow", () => {
    const text = read("CONTRIBUTING.md");
    expect(text).toContain("bun install");
    expect(text).toContain("bun run test");
    expect(text).toContain("bun run changeset");
  });

  it("SECURITY states a private reporting channel", () => {
    expect(read("SECURITY.md").toLowerCase()).toContain("report");
  });

  it("CODEOWNERS exists and assigns a default owner", () => {
    expect(existsSync(join(repoRoot, ".github", "CODEOWNERS"))).toBe(true);
    expect(read(".github/CODEOWNERS")).toContain("*");
  });
});
