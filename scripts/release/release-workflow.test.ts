import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const repoRoot = join(import.meta.dirname, "..", "..");
const workflow = readFileSync(join(repoRoot, ".github", "workflows", "release.yml"), "utf8");

describe("release workflow", () => {
  it("requests OIDC + contents write permissions", () => {
    expect(workflow).toContain("id-token: write");
    expect(workflow).toContain("contents: write");
  });

  it("is tokenless: no NPM_TOKEN and no --provenance flag", () => {
    expect(workflow).not.toContain("NPM_TOKEN");
    expect(workflow).not.toContain("--provenance");
  });

  it("pins Node 24 so npm satisfies the trusted-publishing floor", () => {
    expect(workflow).toContain("node-version: 24");
  });

  it("runs the release gate and publishes the packed tarballs", () => {
    expect(workflow).toContain("release:gate");
    expect(workflow).toContain("publish: bun run release:publish");
  });
});
