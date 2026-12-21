import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const repoRoot = join(import.meta.dirname, "..", "..");

const SHIPPED = [
  "@bmesh/core",
  "@bmesh/react",
  "@bmesh/themes",
  "@bmesh/base-ui",
  "@bmesh/finance",
  "@bmesh/export-excel",
  "@bmesh/adapter-kit",
  "@bmesh/adapter-rest",
  "@bmesh/adapter-devextreme-datasource-loader",
  "@bmesh/i18n-i18next",
  "@bmesh/multi-grid",
  "@bmesh/editing",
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
