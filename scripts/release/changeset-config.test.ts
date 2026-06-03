import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const repoRoot = join(import.meta.dirname, "..", "..");

const SHIPPED = [
  "@hbfs-grid/core",
  "@hbfs-grid/react",
  "@hbfs-grid/themes",
  "@hbfs-grid/base-ui",
  "@hbfs-grid/finance",
  "@hbfs-grid/export-excel",
  "@hbfs-grid/adapter-kit",
  "@hbfs-grid/adapter-rest",
  "@hbfs-grid/adapter-devextreme-datasource-loader",
  "@hbfs-grid/i18n-i18next",
  "@hbfs-grid/multi-grid",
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
