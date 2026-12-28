/**
 * The exported names of every public entry, one file per package in `docs/public-names`, so that a new name, or one
 * that is gone, shows in a review. `public-names.test.ts` compares them.
 *
 *   bun run api:names     # writes the files anew
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import ts from "@typescript/typescript6";
import { listPublishablePackages } from "./list-publishable-packages.ts";

const repoRoot = resolve(import.meta.dirname, "../..");
export const NAMES_DIR = join(repoRoot, "docs/public-names");

export interface PublicEntry {
  /** The folder of the package. */
  readonly dir: string;
  readonly pkg: string;
  /** What an app imports: `@bmesh/core/testing`. */
  readonly specifier: string;
  /** The source file that it is built from. */
  readonly file: string;
}

export interface ExportedName {
  readonly name: string;
  readonly kind: "type" | "value" | "value and type";
}

/** The entries of the `exports` of every package that is published. Style sheets have no names. */
export const publicEntries = (): readonly PublicEntry[] =>
  listPublishablePackages().flatMap(({ name, dir }) => {
    const { exports } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as {
      exports: Record<string, unknown>;
    };
    return Object.keys(exports)
      .filter((key) => !key.endsWith(".css"))
      .map((key) => {
        const file = join(dir, "src", key.slice(2), "index.ts");
        if (!existsSync(file)) throw new Error(`${name}: "${key}" has no source ${file}`);
        return { dir, pkg: name, specifier: name + key.slice(1), file };
      });
  });

/** `export type { X }` anywhere on the way makes a class a type. */
const isOnlyType = (declaration: ts.Declaration | undefined): boolean =>
  declaration !== undefined &&
  ts.isExportSpecifier(declaration) &&
  (declaration.isTypeOnly || declaration.parent.parent.isTypeOnly);

/** Sorted by name, as the compiler sees them (it follows `export *`). */
export const exportedNames = (
  entries: readonly PublicEntry[],
): ReadonlyMap<string, readonly ExportedName[]> => {
  const { config } = ts.readConfigFile(join(repoRoot, "tsconfig.typecheck.json"), ts.sys.readFile);
  const { options } = ts.parseJsonConfigFileContent({ ...config, include: [] }, ts.sys, repoRoot);
  const program = ts.createProgram(
    entries.map(({ file }) => file),
    { ...options, types: [] },
  );
  const checker = program.getTypeChecker();
  const kindOf = (symbol: ts.Symbol): ExportedName["kind"] => {
    let at = symbol;
    let isType = false;
    while (at.flags & ts.SymbolFlags.Alias) {
      isType ||= isOnlyType(at.declarations?.[0]);
      const next = checker.getImmediateAliasedSymbol(at);
      if (next === undefined) break;
      at = next;
    }
    if (isType || !(at.flags & ts.SymbolFlags.Value)) return "type";
    return at.flags & ts.SymbolFlags.Type ? "value and type" : "value";
  };
  return new Map(
    entries.map(({ specifier, file }) => {
      const source = program.getSourceFile(file);
      const symbol = source && checker.getSymbolAtLocation(source);
      const names = symbol === undefined ? [] : checker.getExportsOfModule(symbol);
      return [
        specifier,
        names
          .map((name) => ({ name: name.getName(), kind: kindOf(name) }))
          .sort((a, b) => (a.name < b.name ? -1 : 1)),
      ];
    }),
  );
};

/** What each file has to say, by its name. */
export const nameFiles = (): ReadonlyMap<string, string> => {
  const entries = publicEntries();
  const names = exportedNames(entries);
  const files = new Map<string, string>();
  for (const { dir, specifier } of entries) {
    const file = `${dir.replaceAll("\\", "/").split("/").pop()!}.txt`;
    const own = names.get(specifier) ?? [];
    const section = [
      `# ${specifier} (${own.length})`,
      ...own.map(({ name, kind }) => `${name}: ${kind}`),
    ];
    const before = files.get(file) ?? "Written by `bun run api:names`: do not edit.\n";
    files.set(file, `${before}\n${section.join("\n")}\n`);
  }
  return files;
};

if (import.meta.main) {
  const files = nameFiles();
  mkdirSync(NAMES_DIR, { recursive: true });
  for (const file of readdirSync(NAMES_DIR)) {
    if (file.endsWith(".txt") && !files.has(file)) rmSync(join(NAMES_DIR, file));
  }
  for (const [file, text] of files) writeFileSync(join(NAMES_DIR, file), text);
  process.stdout.write(`${files.size} files in ${dirname(NAMES_DIR)}/public-names\n`);
}
