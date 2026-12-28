/**
 * T-DOC-01 docs coverage (R-NFR-15): every exported name of the root of each published package is mentioned in code
 * position (fenced block or inline code) on a docs page under `apps/docs/src`. Not those of the entries below it:
 * `@bmesh/core/internal` promises nothing, so its names need no page. A name of a root that needs none either stands
 * in `api-coverage-allowlist.json` with the reason.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { exportedNames, publicEntries } from "../../../scripts/release/public-names.ts";

const here = dirname(fileURLToPath(import.meta.url));
const docsSrc = resolve(here, "../src");
const allowlistPath = join(here, "api-coverage-allowlist.json");
const INTERNAL = "@bmesh/core/internal";

/** By package and name: why it has no page. */
type Allowlist = Record<string, Record<string, string>>;

const collectDocs = (dir: string, out: string[]): void => {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) collectDocs(path, out);
    else if (/\.(md|mdx|astro)$/.test(name)) out.push(path);
  }
};

/** Text of code positions of the docs: fenced blocks and inline code (all of `.astro` markup). */
const docsCodeText = (): string => {
  const files: string[] = [];
  collectDocs(docsSrc, files);
  const chunks: string[] = [];
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    if (file.endsWith(".astro")) {
      chunks.push(text);
      continue;
    }
    for (const match of text.matchAll(/```[\s\S]*?```|`[^`\n]+`/g)) chunks.push(match[0]);
  }
  return chunks.join("\n");
};

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const isDocumented = (text: string, symbol: string): boolean =>
  new RegExp(`(?<![\\w$])${escapeRegExp(symbol)}(?![\\w$])`).test(text);

describe("T-DOC-01 docs coverage", { timeout: 60_000 }, () => {
  const exported = exportedNames(publicEntries().filter(({ pkg, specifier }) => specifier === pkg));
  const text = docsCodeText();
  const allowlist = JSON.parse(readFileSync(allowlistPath, "utf8")) as Allowlist;
  const gaps = [...exported].flatMap(([entry, names]) =>
    names.filter(({ name }) => !isDocumented(text, name)).map(({ name }) => `${entry}: ${name}`),
  );
  const allowed = Object.entries(allowlist).flatMap(([entry, names]) =>
    Object.keys(names).map((name) => `${entry}: ${name}`),
  );

  it("T-DOC-01 finds the exports of every published package", () => {
    // `@bmesh/themes` ships CSS only (`export {}`).
    for (const [entry, names] of exported) {
      if (entry !== "@bmesh/themes") expect(names.length, `${entry} exports nothing`).not.toBe(0);
    }
    expect([...exported.keys()]).toEqual(expect.arrayContaining(["@bmesh/core", "@bmesh/react"]));
  });

  it("T-DOC-01 every exported symbol is documented or on the recorded allow-list", () => {
    const fresh = gaps.filter((gap) => !allowed.includes(gap));
    expect(
      fresh,
      `New undocumented exports. Mention each on a docs page under apps/docs/src (inline code or a fenced ` +
        `example). What only our own packages use goes to ${INTERNAL}:\n${fresh.join("\n")}`,
    ).toEqual([]);
  });

  it("T-DOC-01 the allow-list has only names that need it, each with a reason", () => {
    expect(allowed.filter((name) => !gaps.includes(name))).toEqual([]);
    for (const reason of Object.values(allowlist).flatMap((names) => Object.values(names))) {
      expect(reason.length).toBeGreaterThan(20);
    }
  });
});

describe("removed API", () => {
  /** The code form of each name: the words stay good English. */
  const removed =
    /\b(sortDebounceMs|gapPolicy|maxCachedRanges|GroupPathKey|GridStateV[12]|migrateGridState|LegacyGridStateSelection|GridStateSelection|WithSavedSelection|dottedPaths|liveUpdates|MutationCapabilities|totalsDelivery|selectionSearchAndParams|attachDraftSource)\b|refetch\(|`refetch`|`mutations`|`projection`|projection:|Query\.projection/;

  it("is named on no docs page", () => {
    const pages: string[] = [];
    collectDocs(docsSrc, pages);
    const named = pages.flatMap((page) =>
      readFileSync(page, "utf8")
        .split("\n")
        .filter((line) => removed.test(line))
        .map((line) => `${page}: ${line}`),
    );
    expect(named).toEqual([]);
  });
});
