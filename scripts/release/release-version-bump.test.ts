import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { listPublishablePackages } from "./list-publishable-packages.ts";

const repoRoot = join(import.meta.dirname, "..", "..");

interface Manifest {
  version?: string;
  peerDependencies?: Record<string, string>;
}

interface ChangesetConfig {
  ___experimentalUnsafeOptions_WILL_CHANGE_IN_PATCH?: {
    onlyUpdatePeerDependentsWhenOutOfRange?: boolean;
  };
}

/**
 * Regression guard for the 0.0.0 -> 0.1.0 first-release bump.
 *
 * Changesets escalates a fixed-lockstep group to a *major* `1.0.0` (rather than
 * the intended `0.1.0`) when any group member declares another group member as a
 * `peerDependency` with a `workspace:` range. The `workspace:` range resolves to
 * the dependency's concrete old version (`0.0.0`), which the new `0.1.0` leaves,
 * tripping the `shouldBumpMajor` peer-dependency rule. The fix is two-fold:
 *
 *   1. `.changeset/config.json` sets
 *      `___experimentalUnsafeOptions_WILL_CHANGE_IN_PATCH.onlyUpdatePeerDependentsWhenOutOfRange`
 *      so peer dependents only escalate to major when they truly leave range.
 *   2. Internal `@bmesh/*` peer ranges are `*` in the repo, so the lockstep bump never leaves
 *      them. `pack-packages.ts` publishes `^<version>` in their place.
 *
 * Together these keep the first public release at `0.1.0`.
 */
describe("release version bump", () => {
  it("keeps source package versions at 0.0.0 (the changeset records the bump)", () => {
    for (const pkg of listPublishablePackages()) {
      const manifest = JSON.parse(readFileSync(join(pkg.dir, "package.json"), "utf8")) as Manifest;
      expect(manifest.version, `${pkg.name} version`).toBe("0.0.0");
    }
  });

  it("declares every @bmesh/* peer dependency as `*`, which the pack step replaces", () => {
    for (const pkg of listPublishablePackages()) {
      const manifest = JSON.parse(readFileSync(join(pkg.dir, "package.json"), "utf8")) as Manifest;
      for (const [dep, range] of Object.entries(manifest.peerDependencies ?? {})) {
        if (dep.startsWith("@bmesh/")) {
          expect(
            range,
            `${pkg.name} peerDependency "${dep}": any real range escalates the lockstep bump to major`,
          ).toBe("*");
        }
      }
    }
  });

  it("enables onlyUpdatePeerDependentsWhenOutOfRange in changeset config", () => {
    const config = JSON.parse(
      readFileSync(join(repoRoot, ".changeset", "config.json"), "utf8"),
    ) as ChangesetConfig;
    expect(
      config.___experimentalUnsafeOptions_WILL_CHANGE_IN_PATCH
        ?.onlyUpdatePeerDependentsWhenOutOfRange,
    ).toBe(true);
  });
});
