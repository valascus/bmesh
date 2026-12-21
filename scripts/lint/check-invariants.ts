/**
 * Invariant test guard (master plan §3, INV-*): no test whose title starts with a plan test ID
 * (`T-FD-01`, `T-LC-03`, ...) may be declared with `.skip`, `.todo`, `.fails`, `.skipIf(...)` or
 * the `xit`/`xtest`/`xdescribe` aliases. `oxlint` has no plugin hook for this, so it is a script
 * wired into `bun run lint`.
 *
 *   bun scripts/lint/check-invariants.ts [root...]
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/** Test-ID families whose tests enforce INV-n invariants (master plan §3). */
export const GUARDED_FAMILIES = [
  "FD",
  "LC",
  "BC",
  "GT",
  "SL",
  "RR",
  "CR",
  "EX",
  "AU",
  "AG",
  "ST",
  "VM",
  "QS",
  "VS",
  "LV",
  "KB",
  "VZ",
  "RN",
  "ED",
  "PF",
] as const;

/**
 * Planned-but-not-yet-implemented acceptance IDs that may be declared as `it.todo("T-…")`
 * placeholders (and ONLY `.todo`: `.skip`/`.fails`/`.skipIf`/`x*` stay forbidden). Phase v2-02
 * Step 0 scaffolds the P2 test files; each stream deletes its IDs from this list in the commit
 * that turns the placeholder into a real test. The list must be empty when P2 exits.
 */
export const PENDING_TODO_IDS: ReadonlySet<string> = new Set([
  // P2 stream (a): render layer
  "T-RN-01",
  "T-RN-02",
  "T-RN-03",
  "T-RN-04",
  "T-RN-05",
  "T-RN-07",
  "T-RN-09",
  "T-RN-10",
  "T-RN-11",
  "T-FD-06",
  "T-VZ-06",
  "T-LC-08",
  // P2 stream (b): parts, geometry
  "T-ST-06",
  "T-LC-07",
  "T-FD-13",
  // P2 stream (c): keyboard
  ...Array.from({ length: 16 }, (_, i) => `T-KB-${String(i + 1).padStart(2, "0")}`),
  "T-KB-18",
]);

const FAMILIES = GUARDED_FAMILIES.join("|");
const TITLE = `\\s*\\(\\s*(["'\`])(T-(?:${FAMILIES})-\\d+)`;
// One level of nested parentheses is enough for `.skipIf(process.env.CI)` / `.skipIf(a(b))`.
const ARGS = "(?:\\((?:[^()]|\\([^()]*\\))*\\))?";
const CHAIN = `((?:\\.[A-Za-z]+${ARGS})*)`;
// `it.skip("T-..."`, `test.concurrent.skipIf(cond)("T-..."`, `describe.todo("T-..."`
const DOTTED = new RegExp(`\\b(?:it|test|describe)${CHAIN}${ARGS}${TITLE}`, "g");
// `xit("T-..."`, `xtest(...)`, `xdescribe(...)`
const X_ALIAS = new RegExp(`\\b(xit|xtest|xdescribe)${TITLE}`, "g");
const FORBIDDEN_MODIFIER = /^\.(skip|todo|fails|skipIf)\b/;

export interface Violation {
  readonly file: string;
  readonly line: number;
  readonly text: string;
}

const lineOf = (source: string, index: number): number => {
  let line = 1;
  for (let i = 0; i < index; i += 1) if (source.charCodeAt(i) === 10) line += 1;
  return line;
};

/** Finds forbidden declarations in one source file. */
export const findViolations = (file: string, source: string): readonly Violation[] => {
  const violations: Violation[] = [];
  const report = (index: number, text: string): void => {
    violations.push({ file, line: lineOf(source, index), text: text.replace(/\s+/g, " ").trim() });
  };
  for (const match of source.matchAll(DOTTED)) {
    const chain = match[1] ?? "";
    const modifiers = chain.match(/\.[A-Za-z]+/g) ?? [];
    const id = match[3] ?? "";
    const pendingTodo =
      PENDING_TODO_IDS.has(id) && modifiers.length > 0 && modifiers.every((m) => m === ".todo");
    if (!pendingTodo && modifiers.some((modifier) => FORBIDDEN_MODIFIER.test(modifier))) {
      report(match.index ?? 0, match[0]);
    }
  }
  for (const match of source.matchAll(X_ALIAS)) report(match.index ?? 0, match[0]);
  return violations;
};

const TEST_FILE = /\.(test|spec)\.(ts|tsx)$/;
// Holds violating fixtures as string literals.
const SELF_TEST = "scripts/lint/check-invariants.test.ts";
const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  "dist-perf",
  "coverage",
  "playwright-report",
  "test-results",
  ".git",
  ".claude",
  ".astro",
]);

const walk = (dir: string, out: string[]): void => {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const path = join(dir, name);
    const stats = statSync(path);
    if (stats.isDirectory()) walk(path, out);
    else if (TEST_FILE.test(name)) out.push(path);
  }
};

export const scan = (root: string): readonly Violation[] => {
  const files: string[] = [];
  walk(root, files);
  return files.flatMap((file) => {
    const name = relative(root, file).replaceAll("\\", "/");
    return name === SELF_TEST ? [] : findViolations(name, readFileSync(file, "utf8"));
  });
};

if (import.meta.main) {
  const roots = process.argv.slice(2);
  const violations = (roots.length > 0 ? roots : ["."]).flatMap(scan);
  if (violations.length > 0) {
    for (const v of violations) {
      process.stderr.write(`${v.file}:${v.line}: invariant test must not be disabled: ${v.text}\n`);
    }
    process.stderr.write(
      `\n${violations.length} disabled invariant test(s). Tests whose title starts with a T-XX-nn ID ` +
        "may not use .skip/.todo/.fails/.skipIf/xit (master plan §3).\n",
    );
    process.exit(1);
  }
  process.stdout.write("invariant tests OK (no skipped T-XX-nn tests)\n");
}
