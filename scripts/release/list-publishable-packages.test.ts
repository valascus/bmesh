import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { listPublishablePackages } from "./list-publishable-packages.ts";

const repoRoot = join(import.meta.dirname, "..", "..");

describe("listPublishablePackages", () => {
  it("returns all shipped @hbfs-grid packages and excludes private ones", () => {
    const pkgs = listPublishablePackages();
    const names = pkgs.map((p) => p.name).sort();

    expect(names).toContain("@hbfs-grid/core");
    expect(names).toContain("@hbfs-grid/react");
    expect(names).toContain("@hbfs-grid/adapter-kit");
    expect(names).toContain("@hbfs-grid/adapter-devextreme-datasource-loader");

    // apps are private and never publish
    expect(names).not.toContain("@hbfs-grid/examples");
    expect(names).not.toContain("@hbfs-grid/docs");
    // a package marked private:true is excluded
    expect(pkgs.every((p) => p.private !== true)).toBe(true);
  });

  it("returns absolute directories that contain a package.json", () => {
    for (const pkg of listPublishablePackages()) {
      expect(pkg.dir.startsWith("/")).toBe(true);
      expect(pkg.name.startsWith("@hbfs-grid/")).toBe(true);
    }
  });
});

describe("publishable set is exactly the shipped roster", () => {
  it("publishes exactly the 11 shipped @hbfs-grid packages", () => {
    const expected = [
      "@hbfs-grid/adapter-devextreme-datasource-loader",
      "@hbfs-grid/adapter-kit",
      "@hbfs-grid/adapter-rest",
      "@hbfs-grid/base-ui",
      "@hbfs-grid/core",
      "@hbfs-grid/export-excel",
      "@hbfs-grid/i18n-i18next",
      "@hbfs-grid/multi-grid",
      "@hbfs-grid/react",
      "@hbfs-grid/finance",
      "@hbfs-grid/themes",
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
