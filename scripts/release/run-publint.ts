import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { listPublishablePackages } from "./list-publishable-packages.ts";

const run = (command: string, args: readonly string[], cwd: string): boolean => {
  const result = spawnSync(command, args, { cwd, stdio: "inherit" });
  return result.status === 0;
};

interface Manifest {
  exports?: Record<string, unknown>;
}

// CSS asset subpaths (e.g. "./styles.css") are not JS/type modules, so attw
// cannot resolve them to declarations — that is expected, not a packaging bug.
// Exclude them from attw analysis; publint --strict still validates them.
const cssEntrypoints = (dir: string): readonly string[] => {
  const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as Manifest;
  return Object.keys(manifest.exports ?? {})
    .filter((key) => key.endsWith(".css"))
    .map((key) => key.replace(/^\.\//, ""));
};

let failed = false;
for (const pkg of listPublishablePackages()) {
  process.stdout.write(`\n=== ${pkg.name} ===\n`);
  // publint validates the published file layout + exports map.
  if (!run("bunx", ["publint", "--strict"], pkg.dir)) failed = true;
  // attw validates that the published types resolve. The "esm-only" profile
  // matches our intentionally ESM-only packages (no CJS entry), and CSS asset
  // entrypoints are excluded because they carry no type declarations.
  const attwArgs = ["@arethetypeswrong/cli", "--pack", "--profile", "esm-only"];
  const cssEntries = cssEntrypoints(pkg.dir);
  if (cssEntries.length > 0) {
    attwArgs.push("--exclude-entrypoints", ...cssEntries);
  }
  if (!run("bunx", attwArgs, pkg.dir)) {
    failed = true;
  }
}

if (failed) {
  process.stderr.write("\npublint/attw gate FAILED\n");
  process.exit(1);
}
process.stdout.write("\npublint/attw gate OK\n");
