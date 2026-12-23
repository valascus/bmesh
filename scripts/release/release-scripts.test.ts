import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const repoRoot = join(import.meta.dirname, "..", "..");
const scripts = (
  JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")) as {
    scripts: Record<string, string>;
  }
).scripts;

describe("release scripts", () => {
  it("defines release:gate composing every gate", () => {
    const gate = scripts["release:gate"] ?? "";
    expect(gate).toContain("check:metadata");
    expect(gate).toContain("check:peer-boundary");
    expect(gate).toContain("publint");
    expect(gate).toContain("smoke-install");
  });

  it("defines release running the gate then the publish step, never changeset publish", () => {
    const release = scripts["release"] ?? "";
    expect(release).toContain("release:gate");
    expect(release).toContain("release:publish");
    expect(Object.values(scripts).join("\n")).not.toContain("changeset publish");
  });

  it("defines a changeset:status dry-run", () => {
    expect(scripts["changeset:status"] ?? "").toContain("changeset status");
  });
});
