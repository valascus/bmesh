/**
 * No React component receives `GridSnapshot` (master plan §6.3, P2 exit gate). Fails when, in a
 * non-test `.tsx` file under a package `src`:
 * - a `*Props` interface or type alias mentions `GridSnapshot`, or
 * - a JSX element is given a `snapshot` prop (`snapshot={...}`).
 *
 *   bun scripts/lint/check-no-snapshot-prop.ts [root...]
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

export interface SnapshotPropViolation {
  readonly file: string;
  readonly line: number;
  readonly text: string;
}

const lineOf = (source: string, index: number): number => {
  let line = 1;
  for (let i = 0; i < index; i += 1) if (source.charCodeAt(i) === 10) line += 1;
  return line;
};

/** The body of a `*Props` declaration starting at `start`: up to its balanced closing brace or `;`. */
const declarationBody = (source: string, start: number): string => {
  let depth = 0;
  for (let i = start; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === "{" || ch === "<" || ch === "(") depth += 1;
    else if (ch === "}" || ch === ">" || ch === ")") {
      depth -= 1;
      if (depth === 0 && ch === "}") return source.slice(start, i + 1);
    } else if (ch === ";" && depth === 0) return source.slice(start, i);
  }
  return source.slice(start);
};

const PROPS_DECL = /\b(?:interface|type)\s+(\w*Props)\b/g;
const SNAPSHOT_JSX_PROP = /<[A-Z][\w.]*(?:<[^>]*>)?[^<>]*?\ssnapshot=\{/g;

export const findSnapshotProps = (file: string, source: string): SnapshotPropViolation[] => {
  const violations: SnapshotPropViolation[] = [];
  for (const match of source.matchAll(PROPS_DECL)) {
    const index = match.index ?? 0;
    if (/\bGridSnapshot\b/.test(declarationBody(source, index))) {
      violations.push({
        file,
        line: lineOf(source, index),
        text: `${match[1]} includes GridSnapshot`,
      });
    }
  }
  for (const match of source.matchAll(SNAPSHOT_JSX_PROP)) {
    const index = match.index ?? 0;
    violations.push({ file, line: lineOf(source, index), text: "a component receives `snapshot`" });
  }
  return violations;
};

const SKIP_DIRS = new Set(["node_modules", "dist", "dist-perf", "coverage", ".git", ".claude"]);
const COMPONENT_FILE = /\.tsx$/;
const TEST_FILE = /\.(test|spec)\.tsx$/;

const walk = (dir: string, out: string[]): void => {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (COMPONENT_FILE.test(name) && !TEST_FILE.test(name)) out.push(path);
  }
};

export const scanSnapshotProps = (root: string): SnapshotPropViolation[] => {
  const files: string[] = [];
  walk(root, files);
  return files.flatMap((file) =>
    findSnapshotProps(relative(".", file).replaceAll("\\", "/"), readFileSync(file, "utf8")),
  );
};

if (import.meta.main) {
  const roots = process.argv.slice(2);
  const violations = (roots.length > 0 ? roots : ["packages"]).flatMap(scanSnapshotProps);
  if (violations.length > 0) {
    for (const v of violations) process.stderr.write(`${v.file}:${v.line}: ${v.text}\n`);
    process.stderr.write(
      `\n${violations.length} component(s) take a GridSnapshot. Read state through useGridSelector or pass a slice (master plan §6.3).\n`,
    );
    process.exit(1);
  }
  process.stdout.write("no component receives GridSnapshot\n");
}
