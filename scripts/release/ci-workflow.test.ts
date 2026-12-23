import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const repoRoot = join(import.meta.dirname, "..", "..");
const workflowsDir = join(repoRoot, ".github", "workflows");
const read = (file: string): string =>
  readFileSync(join(workflowsDir, file), "utf8").replaceAll("\r\n", "\n");
const workflows = readdirSync(workflowsDir).map((file) => ({ file, text: read(file) }));

/** The jobs of ci.yml by id: the lines from "  <id>:" to the next one. */
const jobs = new Map(
  read("ci.yml")
    .split("\njobs:\n")[1]
    ?.split(/^ {2}(?=[\w-]+:$)/m)
    .slice(1)
    .map((text) => [text.slice(0, text.indexOf(":")), text]),
);
const job = (id: string): string => jobs.get(id) ?? "";

/** The list of a matrix key: `part: [1, 2]`. */
const listOf = (text: string, key: string): readonly string[] =>
  new RegExp(`^ +${key}: \\[(.*)\\]$`, "m").exec(text)?.[1]?.split(", ") ?? [];

const upTo = (count: number): readonly string[] =>
  Array.from({ length: count }, (_, index) => String(index + 1));

describe("ci workflow", () => {
  it("compares changesets with the base branch in a clone that has its history", () => {
    expect(job("changeset")).toContain("changeset:status --since=origin/main");
    expect(job("changeset")).toContain("fetch-depth: 0");
    expect(job("changeset")).not.toContain("--depth");
  });

  it("runs every part of the unit tests", () => {
    const parts = listOf(job("unit"), "part");
    expect(parts).toEqual(upTo(parts.length));
    expect(parts.length).toBeGreaterThan(0);
    expect(job("unit")).toContain(`--shard=\${{ matrix.part }}/${parts.length}`);
  });

  it("runs every part of the browser tests, in both browsers", () => {
    const browser = job("browser");
    expect(browser).toContain("--shard=${{ matrix.part }}/${{ matrix.parts }}");
    const parts = listOf(browser, "part");
    expect(listOf(browser, "parts")).toEqual([String(parts.length)]);
    expect(parts).toEqual(upTo(parts.length));
    const firefox = [...browser.matchAll(/project: firefox, parts: (\d+), part: (\d+)/g)];
    expect(firefox.map((match) => match[2])).toEqual(upTo(firefox.length));
    expect(firefox.length).toBeGreaterThan(0);
    for (const match of firefox) expect(match[1]).toBe(String(firefox.length));
  });

  it("leaves out only the @perf tests, which perf.yml runs", () => {
    expect(job("browser")).toContain("--grep-invert=@perf\n");
    expect(read("perf.yml")).toContain('--grep "@perf (fetch|memory)"');
  });

  it("installs the packages on Linux and on Windows", () => {
    expect(listOf(job("install"), "os")).toEqual(["ubuntu-latest", "windows-latest"]);
  });
});

describe("workflows", () => {
  const { scripts } = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")) as {
    scripts: Record<string, string>;
  };

  it.each(workflows)("$file runs only scripts that exist", ({ text }) => {
    for (const [, script = ""] of text.matchAll(/\bbun run ([\w:-]+)/g)) {
      expect(Object.keys(scripts).concat("changeset")).toContain(script);
    }
  });

  it.each(workflows)("$file pins Bun", ({ text }) => {
    expect(text).not.toContain("bun-version: latest");
  });
});
