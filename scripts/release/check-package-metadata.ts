import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { listPublishablePackages } from "./list-publishable-packages.ts";

const REQUIRED_STRING_FIELDS = ["description", "license", "homepage", "author"] as const;

interface Manifest {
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
