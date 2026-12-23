import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { type PackedPackage, packPackages } from "./pack-packages.ts";
import { runCommand } from "./run-command.ts";

const modules = join(import.meta.dirname, "..", "..", "node_modules");
const PUBLINT = join(modules, "publint", "src", "cli.js");
const ATTW = join(modules, "@arethetypeswrong", "cli", "dist", "index.js");

// Both tools read the tarballs that are published, not the folders of the repo: the manifests differ.
const passes = async (
  { name, tarball, manifest }: PackedPackage,
  dir: string,
): Promise<boolean> => {
  const file = basename(tarball);
  // CSS subpaths (e.g. "./styles.css") have no types, so attw cannot check them; publint does. The
  // "esm-only" profile is for packages without a CommonJS entry, as all of these are.
  const styles = Object.keys(manifest.exports ?? {})
    .filter((key) => key.endsWith(".css"))
    .map((key) => key.slice(2));
  const exclude = styles.length > 0 ? ["--exclude-entrypoints", ...styles] : [];
  const results = await Promise.all([
    runCommand("node", [PUBLINT, file, "--strict"], dir),
    runCommand("node", [ATTW, file, "--profile", "esm-only", ...exclude], dir),
  ]);
  process.stdout.write(`\n=== ${name} ===\n${results.map(({ output }) => output).join("\n")}`);
  return results.every(({ status }) => status === 0);
};

const dir = mkdtempSync(join(tmpdir(), "bmesh-publint-"));
try {
  const packages = await packPackages(dir);
  const results = await Promise.all(packages.map((pkg) => passes(pkg, dir)));
  const ok = results.every(Boolean);
  process.stdout.write(`\npublint/attw gate ${ok ? "OK" : "FAILED"}\n`);
  if (!ok) process.exitCode = 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
