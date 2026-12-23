import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { listPublishablePackages } from "./list-publishable-packages.ts";

const repoRoot = join(import.meta.dirname, "..", "..");
const names = listPublishablePackages().map((pkg) => pkg.name);

describe("lists of the published packages", () => {
  it.each([
    "README.md",
    "docs/RELEASING.md",
    "apps/docs/src/content/docs/releasing.md",
    "apps/docs/public/llms.txt",
  ])("%s names every package", (file) => {
    const text = readFileSync(join(repoRoot, file), "utf8");
    // The whole name: `@bmesh/adapter` must not count as named by `@bmesh/adapter-kit`.
    const missing = names.filter((name) => !new RegExp(`${name}(?![\\w-])`).test(text));
    expect(missing).toEqual([]);
  });
});
