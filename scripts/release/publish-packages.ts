import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { packPackages, type PackedPackage } from "./pack-packages.ts";
import { type CommandResult, runCommand } from "./run-command.ts";

/**
 * Publishes the tarballs of `pack-packages.ts`, in place of `changeset publish`, which publishes the
 * folders and with them the `workspace:` ranges. Then `changeset tag` makes the git tags; its
 * "New tag:" lines tell changesets/action what was released.
 */

export type RunNpm = (args: readonly string[]) => Promise<CommandResult>;

const isPublished = async (pkg: PackedPackage, npm: RunNpm): Promise<boolean> => {
  const { status, output } = await npm(["view", `${pkg.name}@${pkg.version}`, "version"]);
  if (status === 0) return output.trim() !== "";
  // Only a clear "not found" means new. After any other failure nothing is known, so nothing is published.
  if (/\bE404\b/.test(output)) return false;
  throw new Error(`cannot tell whether ${pkg.name}@${pkg.version} is published\n${output}`);
};

/** Publishes what the registry does not have yet, and stops at the first failure: a second run goes on there. */
export const publishPackages = async (
  packages: readonly PackedPackage[],
  npm: RunNpm,
): Promise<readonly string[]> => {
  const published: string[] = [];
  for (const pkg of packages) {
    if (await isPublished(pkg, npm)) continue;
    const { status, output } = await npm(["publish", pkg.tarball, "--access", "public"]);
    if (status !== 0)
      throw new Error(`npm publish of ${pkg.name}@${pkg.version} failed\n${output}`);
    published.push(`${pkg.name}@${pkg.version}`);
  }
  return published;
};

if (import.meta.main) {
  const workdir = mkdtempSync(join(tmpdir(), "bmesh-publish-"));
  try {
    const packages = await packPackages(workdir);
    if (process.argv.includes("--dry-run")) {
      for (const pkg of packages)
        process.stdout.write(`would publish ${pkg.name}@${pkg.version}\n`);
    } else {
      const published = await publishPackages(packages, (args) => runCommand("npm", args, workdir));
      process.stdout.write(`published: ${published.join(", ") || "nothing new"}\n`);
      const tag = await runCommand("bunx", ["changeset", "tag"], process.cwd());
      process.stdout.write(tag.output);
      process.exitCode = tag.status;
    }
  } finally {
    rmSync(workdir, { recursive: true, force: true });
  }
}
