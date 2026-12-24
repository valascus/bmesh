import { describe, expect, it } from "vitest";
import { listPublishablePackages } from "./list-publishable-packages.ts";
import {
  inPublishOrder,
  type PackageManifest,
  publishedManifest,
  readManifest,
} from "./pack-packages.ts";

const VERSION = "0.3.1";
const packages = listPublishablePackages();
const versions = new Map(packages.map(({ name }) => [name, VERSION]));
const published = packages.map(({ name, dir }) => ({
  name,
  manifest: publishedManifest(readManifest(dir), versions),
}));

describe("published manifests", () => {
  it.each(published)("$name has ranges that npm can follow", ({ manifest }) => {
    expect(JSON.stringify(manifest)).not.toContain("workspace:");
    for (const [name, range] of Object.entries({
      ...manifest.dependencies,
      ...manifest.peerDependencies,
    })) {
      if (name.startsWith("@bmesh/")) expect(range, name).toBe(`^${VERSION}`);
      else expect(range, name).toMatch(/^\^\d+\.\d+\.\d+( \|\| \^\d+\.\d+\.\d+)*$/);
    }
  });

  it("refuses a dependency on a package that is not published", () => {
    const manifest: PackageManifest = {
      name: "@bmesh/a",
      version: VERSION,
      dependencies: { "@bmesh/private": "workspace:^" },
    };
    expect(() => publishedManifest(manifest, versions)).toThrow("not published");
  });

  it("refuses a range between the packages that it does not know", () => {
    const manifest: PackageManifest = {
      name: "@bmesh/a",
      version: VERSION,
      peerDependencies: { "@bmesh/core": ">=0.1.0" },
    };
    expect(() => publishedManifest(manifest, versions)).toThrow("no rule");
  });

  it("puts each package after those that it needs", () => {
    const names = inPublishOrder(published.toReversed()).map(({ name }) => name);
    expect(names).toHaveLength(packages.length);
    for (const { name, manifest } of published) {
      for (const needed of Object.keys({
        ...manifest.dependencies,
        ...manifest.peerDependencies,
      })) {
        if (needed.startsWith("@bmesh/")) {
          expect(names.indexOf(needed), `${needed} before ${name}`).toBeLessThan(
            names.indexOf(name),
          );
        }
      }
    }
  });
});
