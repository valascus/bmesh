import { describe, expect, it } from "vitest";
import type { PackedPackage } from "./pack-packages.ts";
import { publishPackages, type RunNpm } from "./publish-packages.ts";

const packed = (name: string): PackedPackage => ({
  name,
  version: "0.1.0",
  tarball: `${name}.tgz`,
  manifest: { name, version: "0.1.0" },
});
const packages = [packed("a"), packed("b"), packed("c")];

/** A registry that knows some packages. Nothing here reaches npm. */
const registry = (known: readonly string[], failing: Readonly<Record<string, string>> = {}) => {
  const uploads: string[] = [];
  const npm: RunNpm = async ([command, subject = "", ...rest]) => {
    const failure = failing[`${command} ${subject}`];
    if (failure !== undefined) return { status: 1, output: failure };
    if (command === "view") {
      return known.includes(subject)
        ? { status: 0, output: "0.1.0\n" }
        : { status: 1, output: "npm error code E404" };
    }
    expect([command, ...rest]).toEqual(["publish", "--access", "public"]);
    uploads.push(subject);
    return { status: 0, output: "" };
  };
  return { npm, uploads };
};

describe("publishPackages", () => {
  it("publishes the tarballs in the given order, and not what is there already", async () => {
    const { npm, uploads } = registry(["b@0.1.0"]);
    expect(await publishPackages(packages, npm)).toEqual(["a@0.1.0", "c@0.1.0"]);
    expect(uploads).toEqual(["a.tgz", "c.tgz"]);
  });

  it("publishes a new version of a known package, for which npm prints nothing", async () => {
    const { uploads, npm } = registry([]);
    const quiet: RunNpm = async (args) =>
      args[0] === "view" ? { status: 0, output: "" } : npm(args);
    await publishPackages(packages, quiet);
    expect(uploads).toHaveLength(3);
  });

  it("publishes nothing when the registry does not answer", async () => {
    const { npm, uploads } = registry([], { "view a@0.1.0": "npm error code ETIMEDOUT" });
    await expect(publishPackages(packages, npm)).rejects.toThrow("cannot tell");
    expect(uploads).toEqual([]);
  });

  it("stops at the first package that fails", async () => {
    const { npm, uploads } = registry([], { "publish b.tgz": "npm error code E403" });
    await expect(publishPackages(packages, npm)).rejects.toThrow("b@0.1.0 failed");
    expect(uploads).toEqual(["a.tgz"]);
  });
});
