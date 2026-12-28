import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { nameFiles, NAMES_DIR } from "./public-names.ts";

const HOW =
  "The exported names changed. If that is meant, run `bun run api:names` and commit docs/public-names, " +
  "so that the change shows in the review.";
const read = (file: string): string =>
  readFileSync(join(NAMES_DIR, file), "utf8").replaceAll("\r\n", "\n");

describe("the exported names", { timeout: 60_000 }, () => {
  const files = nameFiles();

  it("are the committed ones", () => {
    expect(readdirSync(NAMES_DIR).sort(), HOW).toEqual([...files.keys()].sort());
    for (const [file, text] of files) {
      expect(read(file).split("\n"), `${HOW} (${file})`).toEqual(text.split("\n"));
    }
  });

  it("tell values from types, and know every entry", () => {
    const core = files.get("core.txt")!;
    expect(core).toContain("\ncreateGrid: value\n");
    expect(core).toContain("\nGridApi: type\n");
    expect(core).toContain("\nOperator: value and type\n");
    expect(core).toMatch(/\n# @bmesh\/core \(\d+\)\n[^#]*\n# @bmesh\/core\/internal \(\d+\)\n/);
    expect(core).toContain("\n# @bmesh/core/testing (");
    expect(files.get("editing.txt")).toContain("\n# @bmesh/editing/react-hook-form (");
  });

  it("are in one entry of core only", () => {
    const [root, internal] = ["@bmesh/core", "@bmesh/core/internal"].map((entry) => {
      const section = files.get("core.txt")!.split(`\n# ${entry} (`)[1]!.split("\n\n")[0]!;
      return section.split("\n").slice(1);
    });
    expect(internal!.filter((line) => root!.includes(line))).toEqual([]);
  });
});
