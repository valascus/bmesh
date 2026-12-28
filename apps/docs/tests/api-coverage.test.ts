/**
 * T-DOC-01 docs coverage (R-NFR-15): every exported symbol of each published package's
 * `src/index.ts` is mentioned in code position (fenced block or inline code) on a docs page
 * under `apps/docs/src`. Today's gaps are recorded in `api-coverage-allowlist.json`; the test
 * fails only on NEW undocumented exports. Document the symbol (preferred) or, for a symbol that
 * genuinely needs no page, add it to the allow-list with a reviewer's sign-off.
 *
 * Regenerate the allow-list from the current gaps with:
 *   UPDATE_API_COVERAGE_ALLOWLIST=1 bunx vitest run --project scripts apps/docs/tests/api-coverage.test.ts
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "@typescript/typescript6";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../..");
const docsSrc = resolve(here, "../src");
const allowlistPath = join(here, "api-coverage-allowlist.json");

type Allowlist = Record<string, string[]>;

interface PublishedPackage {
  readonly name: string;
  readonly entry: string;
}

const publishedPackages = (): PublishedPackage[] =>
  readdirSync(join(repoRoot, "packages"))
    .map((dir) => join(repoRoot, "packages", dir))
    .filter((dir) => existsSync(join(dir, "package.json")) && existsSync(join(dir, "src/index.ts")))
    .map((dir) => ({
      dir,
      manifest: JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as {
        name: string;
        private?: boolean;
      },
    }))
    .filter(({ manifest }) => manifest.private !== true)
    .map(({ dir, manifest }) => ({ name: manifest.name, entry: join(dir, "src/index.ts") }))
    .sort((a, b) => a.name.localeCompare(b.name));

/** Exported names of each package entry, resolved by the TypeScript checker (follows `export *`). */
const exportedSymbols = (packages: readonly PublishedPackage[]): Map<string, string[]> => {
  const program = ts.createProgram({
    rootNames: packages.map((pkg) => pkg.entry),
    options: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      jsx: ts.JsxEmit.ReactJSX,
      skipLibCheck: true,
      noEmit: true,
      types: [],
    },
  });
  const checker = program.getTypeChecker();
  const out = new Map<string, string[]>();
  for (const pkg of packages) {
    const source = program.getSourceFile(pkg.entry);
    const moduleSymbol = source && checker.getSymbolAtLocation(source);
    const names = moduleSymbol
      ? checker
          .getExportsOfModule(moduleSymbol)
          .map((symbol) => symbol.getName())
          .filter((name) => name !== "default")
      : [];
    out.set(pkg.name, [...new Set(names)].sort());
  }
  return out;
};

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

const undocumentedByPackage = (): Map<string, string[]> => {
  const text = docsCodeText();
  const gaps = new Map<string, string[]>();
  for (const [pkg, symbols] of exportedSymbols(publishedPackages())) {
    gaps.set(
      pkg,
      symbols.filter((symbol) => !isDocumented(text, symbol)),
    );
  }
  return gaps;
};

describe("T-DOC-01 docs coverage", () => {
  const gaps = undocumentedByPackage();

  if (process.env.UPDATE_API_COVERAGE_ALLOWLIST === "1") {
    const next: Allowlist = {};
    for (const [pkg, symbols] of gaps) if (symbols.length > 0) next[pkg] = symbols;
    writeFileSync(allowlistPath, `${JSON.stringify(next, null, 2)}\n`);
  }
  const allowlist = JSON.parse(readFileSync(allowlistPath, "utf8")) as Allowlist;

  it("T-DOC-01 finds the exports of every published package", () => {
    const exported = exportedSymbols(publishedPackages());
    expect([...exported.keys()]).toContain("@bmesh/core");
    expect([...exported.keys()]).toContain("@bmesh/react");
    // `@bmesh/themes` ships CSS only (`export {}`); the code packages must export something.
    for (const pkg of ["@bmesh/core", "@bmesh/react"]) {
      expect(exported.get(pkg)?.length, `${pkg} exports nothing`).toBeGreaterThan(0);
    }
  });

  it("T-DOC-01 every exported symbol is documented or on the recorded allow-list", () => {
    const fresh: string[] = [];
    for (const [pkg, symbols] of gaps) {
      const allowed = new Set(allowlist[pkg] ?? []);
      for (const symbol of symbols) if (!allowed.has(symbol)) fresh.push(`${pkg}: ${symbol}`);
    }
    expect(
      fresh,
      `New undocumented exports. Mention each in a docs page under apps/docs/src (inline code or ` +
        `a fenced example), or record it in apps/docs/tests/api-coverage-allowlist.json:\n${fresh.join("\n")}`,
    ).toEqual([]);
  });

  it("T-DOC-01 allow-list entries are sorted and unique", () => {
    for (const [pkg, symbols] of Object.entries(allowlist)) {
      expect(symbols, pkg).toEqual([...new Set(symbols)].sort());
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
