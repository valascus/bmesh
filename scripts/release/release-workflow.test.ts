import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const repoRoot = join(import.meta.dirname, "..", "..");
const read = (file: string): string =>
  readFileSync(join(repoRoot, ".github", "workflows", file), "utf8").replaceAll("\r\n", "\n");
const workflow = read("release.yml");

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

  it("releases only after the whole of ci.yml is green for the same commit", () => {
    const [, ci = "", release = ""] =
      workflow.split("\njobs:\n")[1]?.split(/^ {2}(?=[\w-]+:$)/m) ?? [];
    expect(ci).toContain("uses: ./.github/workflows/ci.yml");
    expect(release).toContain("needs: ci\n");
    // `always()` or a condition of its own would run the job after a failed CI.
    expect(release).not.toMatch(/^ {4}if:/m);
    expect(read("ci.yml")).toContain("  workflow_call:\n");
  });

  it("runs the CI of main once, as part of the release, with no write rights", () => {
    expect(read("ci.yml").split("\njobs:\n")[0]).not.toContain("push:");
    expect(workflow.split("\njobs:\n")[0]).toContain("contents: read");
    expect(workflow.split("\njobs:\n")[0]).not.toContain("write");
  });
});
