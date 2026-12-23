import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { listPublishablePackages } from "./list-publishable-packages.ts";
import { runOrThrow } from "./run-command.ts";

/**
 * Makes the tarballs that are published. `npm pack` and `npm publish` (and so `changeset publish`)
 * leave `workspace:` ranges in the manifest, and npm then refuses to install the package. So each
 * package is copied to a temporary folder, with a manifest that has real ranges, and packed there.
 * The smoke test, publint and the publish step all take their tarballs from here.
 */

type Ranges = Readonly<Record<string, string>>;

export interface PackageManifest {
  readonly name: string;
  readonly version: string;
  readonly files?: readonly string[];
  readonly exports?: Readonly<Record<string, string | Readonly<Record<string, string>>>>;
  readonly scripts?: Ranges;
  readonly dependencies?: Ranges;
  readonly devDependencies?: Ranges;
  readonly peerDependencies?: Ranges;
}

export interface PackedPackage {
  readonly name: string;
  readonly version: string;
  readonly tarball: string;
  readonly manifest: PackageManifest;
}

export const readManifest = (dir: string): PackageManifest =>
  JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as PackageManifest;

const publishedRange = (
  owner: string,
  name: string,
  range: string,
  versions: ReadonlyMap<string, string>,
): string => {
  if (!name.startsWith("@bmesh/")) return range;
  const version = versions.get(name);
  if (version === undefined) throw new Error(`${owner} needs ${name}, which is not published`);
  switch (range) {
    case "workspace:*":
      return version;
    case "workspace:^":
    // A peer. All packages have one version, and at 0.x a minor may break, so the range is `^`. The
    // manifest in the repo says `*`, because Changesets makes the release 1.0.0 when a peer leaves its range.
    case "*":
      return `^${version}`;
    case "workspace:~":
      return `~${version}`;
    default:
      throw new Error(`${owner}: no rule for the range "${range}" of ${name}`);
  }
};

/** The manifest as npm gets it: real ranges, and nothing that is only for work in the repo. */
export const publishedManifest = (
  manifest: PackageManifest,
  versions: ReadonlyMap<string, string>,
): PackageManifest => {
  const { scripts: _scripts, devDependencies: _devDependencies, ...rest } = manifest;
  const convert = (ranges: Ranges): Ranges =>
    Object.fromEntries(
      Object.entries(ranges).map(([name, range]) => [
        name,
        publishedRange(manifest.name, name, range, versions),
      ]),
    );
  return {
    ...rest,
    ...(rest.dependencies && { dependencies: convert(rest.dependencies) }),
    ...(rest.peerDependencies && { peerDependencies: convert(rest.peerDependencies) }),
  };
};

/** Every file that `exports` names. */
export const exportTargets = (manifest: PackageManifest): readonly string[] =>
  Object.values(manifest.exports ?? {}).flatMap((target) =>
    typeof target === "string" ? [target] : Object.values(target),
  );

/** Packs all public packages into `destination`, those that others need first. */
export const packPackages = async (destination: string): Promise<readonly PackedPackage[]> => {
  const packages = listPublishablePackages();
  const versions = new Map(packages.map((pkg) => [pkg.name, pkg.version]));
  const staging = mkdtempSync(join(tmpdir(), "bmesh-pack-"));
  mkdirSync(destination, { recursive: true });
  try {
    const packed = await Promise.all(
      packages.map(async ({ name, dir, version }): Promise<PackedPackage> => {
        const manifest = publishedManifest(readManifest(dir), versions);
        for (const target of exportTargets(manifest)) {
          if (!existsSync(join(dir, target))) {
            throw new Error(`${name}: exports names ${target}, which is not there. Build first.`);
          }
        }
        const stage = join(staging, name.replace("/", "-"));
        mkdirSync(stage);
        for (const file of [...(manifest.files ?? []), "LICENSE"]) {
          if (existsSync(join(dir, file)))
            cpSync(join(dir, file), join(stage, file), { recursive: true });
        }
        writeFileSync(join(stage, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
        await runOrThrow("npm", ["pack", "--pack-destination", destination], stage);
        const tarball = join(destination, `${name.slice(1).replace("/", "-")}-${version}.tgz`);
        if (!existsSync(tarball)) throw new Error(`${name}: npm pack made no ${tarball}`);
        return { name, version, tarball, manifest };
      }),
    );
    return inPublishOrder(packed);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
};

/** Dependencies and peers before the packages that need them. */
export const inPublishOrder = <T extends Pick<PackedPackage, "name" | "manifest">>(
  packages: readonly T[],
): readonly T[] => {
  const byName = new Map(packages.map((pkg) => [pkg.name, pkg]));
  const ordered = new Set<T>();
  const visit = (pkg: T): void => {
    if (ordered.has(pkg)) return;
    for (const name of Object.keys({
      ...pkg.manifest.dependencies,
      ...pkg.manifest.peerDependencies,
    })) {
      const needed = byName.get(name);
      if (needed) visit(needed);
    }
    ordered.add(pkg);
  };
  for (const pkg of packages) visit(pkg);
  return [...ordered];
};

if (import.meta.main) {
  const destination = process.argv[2];
  if (destination === undefined) {
    process.stderr.write("usage: bun scripts/release/pack-packages.ts <folder>\n");
    process.exit(1);
  }
  for (const { tarball } of await packPackages(resolve(destination))) {
    process.stdout.write(`${tarball}\n`);
  }
}
