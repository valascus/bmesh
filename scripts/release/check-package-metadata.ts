import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { exportTargets, type PackageManifest } from "./pack-packages.ts";
import { listPublishablePackages } from "./list-publishable-packages.ts";

const REQUIRED_STRING_FIELDS = ["description", "license", "homepage", "author"] as const;

const licenceIn = (dir: string): string | undefined => {
  const path = join(dir, "LICENSE");
  return existsSync(path) ? readFileSync(path, "utf8").replaceAll("\r\n", "\n") : undefined;
};

const rootLicence = licenceIn(join(import.meta.dirname, "..", ".."));

interface Manifest extends PackageManifest {
  sideEffects?: boolean | readonly string[];
  description?: string;
  license?: string;
  homepage?: string;
  author?: string;
  keywords?: unknown;
  engines?: { node?: string };
  repository?: { type?: string; url?: string; directory?: string };
  bugs?: { url?: string };
  publishConfig?: { access?: string };
}

export const checkPackageMetadata = (): readonly string[] => {
  const problems: string[] = [];
  for (const pkg of listPublishablePackages()) {
    const manifest = JSON.parse(readFileSync(join(pkg.dir, "package.json"), "utf8")) as Manifest;

    for (const field of REQUIRED_STRING_FIELDS) {
      if (typeof manifest[field] !== "string" || manifest[field] === "") {
        problems.push(`${pkg.name}: missing "${field}"`);
      }
    }
    if (manifest.license !== "MIT") {
      problems.push(`${pkg.name}: license must be "MIT"`);
    }
    // npm packs a licence only from the folder of the package.
    if (licenceIn(pkg.dir) !== rootLicence) {
      problems.push(`${pkg.name}: LICENSE must be a copy of the one of the repo`);
    }
    for (const target of exportTargets(manifest)) {
      if (!manifest.files?.some((file) => target.startsWith(`./${file}/`))) {
        problems.push(`${pkg.name}: "files" leaves out ${target}, which "exports" names`);
      }
      // A bundler drops `import "x.css"` when the manifest says that the file has no side effect.
      const kept =
        Array.isArray(manifest.sideEffects) &&
        (manifest.sideEffects.includes(target) || manifest.sideEffects.includes("**/*.css"));
      if (target.endsWith(".css") && !kept) {
        problems.push(`${pkg.name}: "sideEffects" must name ${target}`);
      }
    }
    if (manifest.sideEffects === undefined || manifest.sideEffects === true) {
      problems.push(`${pkg.name}: "sideEffects" must be false or a list, for tree shaking`);
    }
    if (!Array.isArray(manifest.keywords) || manifest.keywords.length === 0) {
      problems.push(`${pkg.name}: missing non-empty "keywords"`);
    }
    if (typeof manifest.engines?.node !== "string") {
      problems.push(`${pkg.name}: missing "engines.node"`);
    }
    if (typeof manifest.repository?.url !== "string") {
      problems.push(`${pkg.name}: missing "repository.url"`);
    }
    if (manifest.repository?.directory !== `packages/${basename(pkg.dir)}`) {
      problems.push(`${pkg.name}: "repository.directory" must point at its own folder`);
    }
    if (typeof manifest.bugs?.url !== "string") {
      problems.push(`${pkg.name}: missing "bugs.url"`);
    }
    if (manifest.publishConfig?.access !== "public") {
      problems.push(`${pkg.name}: "publishConfig.access" must be "public"`);
    }
  }
  return problems;
};

if (import.meta.main) {
  const problems = checkPackageMetadata();
  if (problems.length > 0) {
    for (const problem of problems) process.stderr.write(`${problem}\n`);
    process.exit(1);
  }
  process.stdout.write("package metadata OK\n");
}
