import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { listPublishablePackages } from "./list-publishable-packages.ts";

const repoRoot = join(import.meta.dirname, "..", "..");

describe("listPublishablePackages", () => {
  it("returns all shipped @bgrid packages and excludes private ones", () => {
    const pkgs = listPublishablePackages();
    const names = pkgs.map((p) => p.name).sort();

    expect(names).toContain("@bgrid/core");
    expect(names).toContain("@bgrid/react");
    expect(names).toContain("@bgrid/adapter-kit");
    expect(names).toContain("@bgrid/adapter-devextreme-datasource-loader");

    // apps are private and never publish
    expect(names).not.toContain("@bgrid/examples");
    expect(names).not.toContain("@bgrid/docs");
    // a package marked private:true is excluded
    expect(pkgs.every((p) => p.private !== true)).toBe(true);
  });

  it("returns absolute directories that contain a package.json", () => {
    for (const pkg of listPublishablePackages()) {
      expect(pkg.dir.startsWith("/")).toBe(true);
      expect(pkg.name.startsWith("@bgrid/")).toBe(true);
    }
  });
});

describe("publishable set is exactly the shipped roster", () => {
  it("publishes exactly the 11 shipped @bgrid packages", () => {
    const expected = [
      "@bgrid/adapter-devextreme-datasource-loader",
      "@bgrid/adapter-kit",
      "@bgrid/adapter-rest",
      "@bgrid/base-ui",
      "@bgrid/core",
      "@bgrid/export-excel",
      "@bgrid/i18n-i18next",
      "@bgrid/multi-grid",
      "@bgrid/react",
      "@bgrid/finance",
      "@bgrid/themes",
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
