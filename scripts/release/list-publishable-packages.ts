import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const repoRoot = join(import.meta.dirname, "..", "..");
const packagesDir = join(repoRoot, "packages");

export interface PublishablePackage {
  readonly name: string;
  readonly dir: string;
  readonly version: string;
  readonly private?: boolean;
}

interface RawPackageJson {
  name?: string;
  version?: string;
  private?: boolean;
}

export const listPublishablePackages = (): readonly PublishablePackage[] => {
  const result: PublishablePackage[] = [];
  for (const entry of readdirSync(packagesDir)) {
    const dir = join(packagesDir, entry);
    if (!statSync(dir).isDirectory()) continue;
    const manifestPath = join(dir, "package.json");
    let raw: RawPackageJson;
    try {
      raw = JSON.parse(readFileSync(manifestPath, "utf8")) as RawPackageJson;
    } catch {
      continue;
    }
    if (raw.private === true) continue;
    if (typeof raw.name !== "string" || !raw.name.startsWith("@hbfs-grid/")) continue;
    result.push({ name: raw.name, dir, version: raw.version ?? "0.0.0" });
  }
  return result.sort((a, b) => a.name.localeCompare(b.name));
};

if (import.meta.main) {
  for (const pkg of listPublishablePackages()) {
    process.stdout.write(`${pkg.name}\n`);
  }
}
