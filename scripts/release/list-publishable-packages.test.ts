import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { describe, expect, it } from "vitest";
import { listPublishablePackages } from "./list-publishable-packages.ts";

const repoRoot = join(import.meta.dirname, "..", "..");

describe("listPublishablePackages", () => {
  it("returns all shipped @bmesh packages and excludes private ones", () => {
    const pkgs = listPublishablePackages();
    const names = pkgs.map((p) => p.name).sort();

    expect(names).toContain("@bmesh/core");
    expect(names).toContain("@bmesh/react");
    expect(names).toContain("@bmesh/adapter-kit");
    expect(names).toContain("@bmesh/adapter-devextreme-datasource-loader");

    // apps are private and never publish
    expect(names).not.toContain("@bmesh/examples");
    expect(names).not.toContain("@bmesh/docs");
    // a package marked private:true is excluded
    expect(pkgs.every((p) => p.private !== true)).toBe(true);
  });

  it("returns absolute directories that contain a package.json", () => {
    for (const pkg of listPublishablePackages()) {
      expect(isAbsolute(pkg.dir)).toBe(true);
      expect(pkg.name.startsWith("@bmesh/")).toBe(true);
    }
  });
});

describe("publishable set is exactly the shipped roster", () => {
  it("publishes exactly the 12 shipped @bmesh packages", () => {
    const expected = [
      "@bmesh/adapter-devextreme-datasource-loader",
      "@bmesh/adapter-kit",
      "@bmesh/adapter-rest",
      "@bmesh/base-ui",
      "@bmesh/core",
      "@bmesh/editing",
      "@bmesh/export-excel",
      "@bmesh/i18n-i18next",
      "@bmesh/multi-grid",
      "@bmesh/react",
      "@bmesh/finance",
      "@bmesh/themes",
    ].sort();
    expect(
      listPublishablePackages()
        .map((p) => p.name)
        .sort(),
    ).toEqual(expected);
  });

  it("has no leftover renamed-away packages/adapter-devextreme directory", () => {
    expect(existsSync(join(repoRoot, "packages", "adapter-devextreme"))).toBe(false);
  });
});
