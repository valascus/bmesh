import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const repoRoot = join(import.meta.dirname, "..", "..");

const SHIPPED = [
  "@bgrid/core",
  "@bgrid/react",
  "@bgrid/themes",
  "@bgrid/base-ui",
  "@bgrid/finance",
  "@bgrid/export-excel",
  "@bgrid/adapter-kit",
  "@bgrid/adapter-rest",
  "@bgrid/adapter-devextreme-datasource-loader",
  "@bgrid/i18n-i18next",
  "@bgrid/multi-grid",
] as const;

describe("changeset config", () => {
  it("locks every shipped package into a single fixed group", () => {
    const config = JSON.parse(
      readFileSync(join(repoRoot, ".changeset", "config.json"), "utf8"),
    ) as { fixed: string[][]; access: string };

    expect(config.access).toBe("public");
    expect(config.fixed).toHaveLength(1);
    const group = config.fixed[0] ?? [];
    for (const pkg of SHIPPED) {
      expect(group).toContain(pkg);
    }
  });
});
