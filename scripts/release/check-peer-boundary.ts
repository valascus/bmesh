import { readFileSync } from "node:fs";
import { join } from "node:path";
import { listPublishablePackages } from "./list-publishable-packages.ts";

const NEUTRAL_PACKAGES = new Set(["@hbfs-grid/core", "@hbfs-grid/react"]);

// Vendor/design-system deps that must never enter the required neutral path.
const FORBIDDEN_PATTERNS = [/^@base-ui\//, /^exceljs$/, /^i18next$/, /^devextreme/];

interface Manifest {
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

export const checkPeerBoundary = (): readonly string[] => {
  const problems: string[] = [];
  for (const pkg of listPublishablePackages()) {
    if (!NEUTRAL_PACKAGES.has(pkg.name)) continue;
    const manifest = JSON.parse(readFileSync(join(pkg.dir, "package.json"), "utf8")) as Manifest;
    const declared = [
      ...Object.keys(manifest.dependencies ?? {}),
      ...Object.keys(manifest.peerDependencies ?? {}),
    ];
    for (const dep of declared) {
      if (FORBIDDEN_PATTERNS.some((pattern) => pattern.test(dep))) {
        problems.push(`${pkg.name}: neutral package must not depend on "${dep}"`);
      }
    }
  }
  return problems;
};

if (import.meta.main) {
  const problems = checkPeerBoundary();
  if (problems.length > 0) {
    for (const problem of problems) process.stderr.write(`${problem}\n`);
    process.exit(1);
  }
  process.stdout.write("peer-dependency boundary OK\n");
}
