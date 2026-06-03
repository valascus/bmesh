# Phase 22 — Release Prep Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. TDD throughout: write the failing check/test, run it and confirm it fails, write the minimal implementation, run it and confirm it passes, then commit with a Conventional Commit message.

**Goal:** Ship hbfs-grid's first public 0.1.0 release as a fixed-lockstep group of real `@hbfs-grid/*` packages via tokenless npm Trusted Publishing (GitHub Actions OIDC), gated by `publint` + `@arethetypeswrong/cli` + a fresh-tarball install smoke and the dist Playwright suite, with full publish metadata, tier-framed READMEs, and contributor/security governance files.

**Architecture:** Phase 22 is the release capstone. **Part A (Pre-21 "Release foundation")** lands *before* Phase 21 and prepares the publishable surface: it locks the canonical `@hbfs-grid` npm scope (fallback `@hbfs-grid-io`), wires the Changesets fixed-lockstep group, and documents the one-time trusted-publishing bootstrap (initial `npm publish --access public` per scoped package + per-package trusted-publisher config). **Part B (the release itself)** adds tokenless Trusted Publishing via `.github/workflows/release.yml` (OIDC, `id-token: write` + `contents: write`, **no `NPM_TOKEN`, no `--provenance`**), publish metadata + `private: true` on non-shipped packages, per-package + root README tier framing, the publint/attw/fresh-tarball-install release gate, a `bun run release` script, and the `CONTRIBUTING.md` / `SECURITY.md` / `CODEOWNERS` / CI `changeset status` dry-run governance.

**Tech Stack:** TypeScript strict mode (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`), Bun workspaces, Vitest (release-gate scripts are tested as `*.test.ts`), Node.js (release runner pinned to **Node 24** so npm ships at **≥ 11.5.1**; floor is **Node ≥ 22.14.0 / npm ≥ 11.5.1**; **npm ≥ 11.10.0** only if using `npm trust github`), `@changesets/cli`, `publint`, `@arethetypeswrong/cli`, GitHub Actions OIDC, oxlint + oxfmt, Conventional Commits, Changesets.

---

## Required Reading

- `docs/plans/2026-06-02-phases-10-22-design.md` — §2 D3/D4/D5, §4 package roster & tiers, §5 **Pre-21** + **Phase 22**, §6 sequencing, §9 deferred.
- `docs/adr/0013-adapter-family-and-authoring-kit.md` — the adapter roster published at 0.1.0 (kit + REST + DataSourceLoader; OData deferred, no stub).
- `docs/plans/2026-05-19-phase-09-detail-rows.md` — exemplar plan format/tone.
- `package.json` (root) — workspace globs, scripts (`build`, `ci`, `changeset`), devDependencies.
- `.changeset/config.json` — `fixed: []` today; baseBranch `main`; `access: "public"`.
- `.github/workflows/ci.yml` — existing CI (Bun, lint/typecheck/test/build).
- `tsdown.config.ts` — package discovery (only dirs with `src/index.ts`), neutral ESM build, react/themes CSS copy.
- `packages/*/package.json` — current state: all `version: 0.0.0`, no `description`/`license`/`repository`/`publishConfig`/`private`, `files: ["dist", "README.md"]`.
- `packages/*/README.md` — current state: Phase-0 skeleton stubs.
- `README.md` (root) — stale package map (lists `adapter-devextreme`, 9 packages).
- `playwright.dist.config.ts` + `apps/examples/tests/hbfs-grid-dist.spec.ts` — the existing dist Playwright suite (`test:browser:dist`) reused as a release gate.

## Prerequisites

- **All earlier phases (0–20) have landed**, plus **Phase 21** (docs site infra) for Part B. Specifically:
  - **Phase 16** created `packages/adapter-kit` (`@hbfs-grid/adapter-kit`, with a `./testing` subpath export).
  - **Phase 17** renamed/replaced `packages/adapter-devextreme` → `packages/adapter-devextreme-datasource-loader` (`@hbfs-grid/adapter-devextreme-datasource-loader`). **This plan assumes that rename is already done** and never references the old `adapter-devextreme` directory except to assert its absence.
  - Phases 18/19/20 shipped `@hbfs-grid/finance`, `@hbfs-grid/multi-grid`, `@hbfs-grid/i18n-i18next` with real implementations.
- **Part A (Tasks 1–4) executes before Phase 21**, because Phase 21's install/import doc copy and Astro `site`/`base` depend on the locked scope. Part B (Tasks 5+) executes after Phase 21.
- This phase **consumes** all earlier phases' public APIs and **does not re-implement** any feature. It owns only release tooling, metadata, governance, and the publish workflow.

## Scope Commitments

- **OWNED — Part A (Pre-21, lands before Phase 21):**
  - Lock the canonical npm scope (`@hbfs-grid`, fallback `@hbfs-grid-io`) with a recorded verification + a `docs/RELEASING.md` decision note.
  - Changesets **fixed lockstep** group covering every shipped package (`config.json` `fixed`).
  - Document the **trusted-publishing bootstrap**: one-time `npm publish --access public` per scoped package, then per-package trusted-publisher config (`npm trust github` needs npm ≥ 11.10.0).
- **OWNED — Part B (the release):**
  - Tokenless npm Trusted Publishing via `.github/workflows/release.yml` (GitHub Actions OIDC; `id-token: write` + `contents: write`; **no `NPM_TOKEN`, no `--provenance`**; Node 24).
  - Publish only real packages; `private: true` on every non-shipped/deferred package.
  - Per-package publish metadata (`version 0.1.0` via changeset, `description`, `license`, `repository`, `homepage`, `bugs`, `keywords`, `author`, `engines`, correct `peerDependencies`/`dependencies`).
  - Per-package README tier framing + root README required-neutral vs optional-battery grouping.
  - Release gate scripts: `publint` + `@arethetypeswrong/cli` + fresh-dir `npm install <tarball>` import smoke, plus the existing dist Playwright suite.
  - `CONTRIBUTING.md`, `SECURITY.md`, `.github/CODEOWNERS`.
  - CI `changeset status` dry-run on PRs.
  - `bun run release` script.
  - **Peer-dep boundary release gate**: assert no neutral package (`@hbfs-grid/core`, `@hbfs-grid/react`) pulls a design-system/vendor dep into its required path.
- **Standard DoD additions:** a docs section (`apps/docs`), a runnable example acknowledgement (release prep ships no new UI; the gate *reuses* the existing examples dist build), no new core message keys (release prep adds none), and a Changeset.
- **NOT in scope (deferred / owned elsewhere):** `@hbfs-grid/adapter-devextreme-odata` (v2, no stub published); the docs *site* deploy workflow (owned by Phase 21, deliberately separate from release); any feature code.

---

## File Structure

**Part A — Pre-21 release foundation:**

- Create: `docs/RELEASING.md` — scope-lock decision + trusted-publishing bootstrap runbook + release runbook.
- Modify: `vitest.config.ts` — add a `scripts` Vitest project so `scripts/release/*.test.ts` run under `bun run test`.
- Modify: `.changeset/config.json` — add the `fixed` lockstep group.
- Create: `scripts/release/changeset-config.test.ts` — asserts the fixed group.
- Create: `scripts/release/list-publishable-packages.ts` — single source of truth for "which packages publish" (reads workspace, excludes `private: true`); used by gate scripts and tests.
- Create: `scripts/release/list-publishable-packages.test.ts`.

**Part B — the release:**

- Modify: `packages/core/package.json`, `packages/react/package.json`, `packages/themes/package.json`, `packages/base-ui/package.json`, `packages/finance/package.json`, `packages/export-excel/package.json`, `packages/adapter-kit/package.json`, `packages/adapter-rest/package.json`, `packages/adapter-devextreme-datasource-loader/package.json`, `packages/i18n-i18next/package.json`, `packages/multi-grid/package.json` — publish metadata + `publishConfig` + `engines` + correct deps.
- Modify: each shipped package's `README.md` — tier framing, install, minimal example, docs link.
- Modify: `README.md` (root) — required-neutral vs optional-battery package map, scope, getting started.
- Create: `scripts/release/check-peer-boundary.ts` + `scripts/release/check-peer-boundary.test.ts` — neutral-path vendor-dep gate.
- Create: `scripts/release/check-package-metadata.ts` + `scripts/release/check-package-metadata.test.ts` — asserts every publishable package has required publish metadata.
- Create: `scripts/release/smoke-install.ts` — packs each publishable package, installs the tarballs in a fresh temp dir, imports each entry.
- Create: `scripts/release/run-publint.ts` — runs `publint` + `attw` over each publishable package.
- Create: `.github/workflows/release.yml` — tokenless Trusted Publishing release workflow.
- Modify: `.github/workflows/ci.yml` — add a `changeset status` dry-run job on PRs.
- Create: `CONTRIBUTING.md`, `SECURITY.md`, `.github/CODEOWNERS`.
- Modify: `package.json` (root) — add `release`, `release:gate`, `publint`, `attw`, `smoke-install`, `check:peer-boundary`, `check:metadata`, `changeset:status` scripts + `publint`/`@arethetypeswrong/cli` devDeps.
- Create: `apps/docs/src/content/releasing.md` (or the docs collection's release page) — docs section (DoD).
- Create: `.changeset/phase-twenty-two-release-prep.md` — the release Changeset (DoD).
- Modify: `docs/plans/INDEX.md` — mark Pre-21 + Phase 22 plan-written.

---

# Part A — Pre-21 Release Foundation (lands before Phase 21)

### Task 1: Lock the npm scope and write the release runbook

**Files:**

- Create: `docs/RELEASING.md`
- Test: `scripts/release/list-publishable-packages.test.ts` (added in Task 3; this task's verification is the scope-availability check command)

- [ ] **Step 1: Run the scope-availability check (record the result)**

Run both candidate scopes; the canonical scope is the first that is unowned (404) or already owned by the hbfs-grid org:

```bash
npm view @hbfs-grid/core 2>&1 | head -5; echo "---"; npm view @hbfs-grid-io/core 2>&1 | head -5
```

Expected: a `404`/`E404 Not Found` for the chosen canonical scope's probe (unclaimed). If `@hbfs-grid` is taken by an unrelated owner, fall back to `@hbfs-grid-io` and treat every `@hbfs-grid/*` reference in this plan as `@hbfs-grid-io/*`. Record the literal command output verbatim in Step 2.

- [ ] **Step 2: Write `docs/RELEASING.md` with the locked decision + bootstrap runbook**

Create `docs/RELEASING.md`:

```markdown
# Releasing hbfs-grid

## Canonical npm scope (locked Pre-21)

- **Canonical scope:** `@hbfs-grid` (fallback `@hbfs-grid-io` if `@hbfs-grid` becomes unavailable).
- **Verification (2026-06-02):** `npm view @hbfs-grid/core` returned `404 Not Found` (scope unclaimed and reservable by the hbfs-grid org). Re-run `npm view @hbfs-grid/core` before the first publish to reconfirm.
- This scope gates Phase 21's install/import doc copy and the Astro `site`/`base`, and Phase 22's publish workflow. Do **not** change it after 0.1.0 without a coordinated rename across every `package.json`, README, and doc.

## Versioning policy

- **Fixed lockstep at 0.x.** Every shipped `@hbfs-grid/*` package bumps to the same version on every release (Changesets `fixed` group). At 0.x a breaking change is a minor bump; we reserve `1.0.0` for "the adapter contract is stable and all v1 packages are published."

## Shipped vs private packages

- **Published at 0.1.0:** `@hbfs-grid/core`, `@hbfs-grid/react`, `@hbfs-grid/themes`, `@hbfs-grid/base-ui`, `@hbfs-grid/finance`, `@hbfs-grid/export-excel`, `@hbfs-grid/adapter-kit`, `@hbfs-grid/adapter-rest`, `@hbfs-grid/adapter-devextreme-datasource-loader`, `@hbfs-grid/i18n-i18next`, `@hbfs-grid/multi-grid` (~11 packages).
- **Not published:** any package marked `private: true` (apps, and any future stub such as `@hbfs-grid/adapter-devextreme-odata`, which is **deferred to v2 with no published stub**).

## One-time trusted-publishing bootstrap (manual, before the first CI release)

A new scoped package cannot have package-level trust configured until the package exists on the registry. Bootstrap each shipped package once, locally, by a maintainer with publish rights:

1. Use Node 24 (ships npm ≥ 11.5.1; `npm trust github` for bulk setup needs npm ≥ 11.10.0):
   ```bash
   node --version   # v24.x
   npm --version    # >= 11.5.1 (>= 11.10.0 for `npm trust github`)
   ```
2. Build all packages: `bun run build`.
3. For each shipped package, publish the initial public version once (creates the package so trust can be attached):
   ```bash
   npm publish --workspace @hbfs-grid/core --access public
   # ...repeat per shipped package, or loop over `bun run release:list`
   ```
4. In the npm web UI (or `npm trust github` if on npm ≥ 11.10.0), configure a **per-package trusted publisher** for each shipped package pointing at this repo's `.github/workflows/release.yml` (GitHub Actions OIDC). After this, CI publishes tokenlessly — no `NPM_TOKEN`.

## Ongoing releases (CI, tokenless)

1. Land feature PRs, each carrying a Changeset (`bun run changeset`).
2. Changesets opens/updates a "Version Packages" release PR. Merging it bumps all packages in lockstep and updates changelogs.
3. The merge triggers `.github/workflows/release.yml`, which runs the release gate and then `changeset publish` over OIDC (no token, no `--provenance` flag — provenance auto-generates for eligible public packages).
```

- [ ] **Step 3: Verify the runbook references the canonical scope consistently**

Run:

```bash
grep -c "@hbfs-grid/" docs/RELEASING.md && ! grep -q "adapter-devextreme\b" docs/RELEASING.md && echo "RUNBOOK-OK"
```

Expected: a non-zero count and `RUNBOOK-OK` (no reference to the renamed-away bare `adapter-devextreme`).

- [ ] **Step 4: Format and commit**

Run: `bun run format:write` then commit.

Commit: `docs(release): lock @hbfs-grid npm scope and add release runbook`

### Task 2: Register the scripts test project, then wire the Changesets fixed-lockstep group

The release-tooling tests live under `scripts/release/`, but the existing `vitest.config.ts` `include` globs are scoped to `packages/**/*.test.ts` only (verified). Before any `scripts/release/*.test.ts` will run under `bun run test`, add a `scripts` Vitest project. Do this first, then add the fixed-lockstep group with its test.

**Files:**

- Modify: `vitest.config.ts`
- Modify: `.changeset/config.json`
- Test: `scripts/release/changeset-config.test.ts` (created here)

- [ ] **Step 1: Add a `scripts` Vitest project**

In `vitest.config.ts`, append a fourth project to the `projects` array (after the `base-ui` project), reusing `workspaceAlias`:

```ts
      {
        resolve: { alias: workspaceAlias },
        test: {
          name: "scripts",
          environment: "node",
          include: ["scripts/**/*.test.ts"],
        },
      },
```

> Without this, `bun run test -- scripts/release/*.test.ts` matches zero files and silently "passes" — defeating every gate test in this plan. This step makes the release tests first-class. (The release test files import sibling modules with explicit `.ts` extensions, e.g. `from "./list-publishable-packages.ts"`, which Vitest resolves directly.)

- [ ] **Step 2: Write a failing test asserting the fixed group lists every shipped package**

Create `scripts/release/changeset-config.test.ts`:

```ts
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const repoRoot = join(import.meta.dirname, "..", "..");

const SHIPPED = [
  "@hbfs-grid/core",
  "@hbfs-grid/react",
  "@hbfs-grid/themes",
  "@hbfs-grid/base-ui",
  "@hbfs-grid/finance",
  "@hbfs-grid/export-excel",
  "@hbfs-grid/adapter-kit",
  "@hbfs-grid/adapter-rest",
  "@hbfs-grid/adapter-devextreme-datasource-loader",
  "@hbfs-grid/i18n-i18next",
  "@hbfs-grid/multi-grid",
] as const;

describe("changeset config", () => {
  it("locks every shipped package into a single fixed group", () => {
    const config = JSON.parse(
      readFileSync(join(repoRoot, ".changeset", "config.json"), "utf8"),
    ) as { fixed: string[][]; access: string };

    expect(config.access).toBe("public");
    expect(config.fixed).toHaveLength(1);
    const group = config.fixed[0] ?? [];
    for (const pkg of SHIPPED) {
      expect(group).toContain(pkg);
    }
  });
});
```

- [ ] **Step 3: Run the test and confirm it fails**

Run: `bun run test -- scripts/release/changeset-config.test.ts`

Expected: FAIL — `config.fixed` is `[]` so `toHaveLength(1)` fails.

- [ ] **Step 4: Add the fixed group to `.changeset/config.json`**

Replace `"fixed": [],` with the lockstep group:

```json
  "fixed": [
    [
      "@hbfs-grid/core",
      "@hbfs-grid/react",
      "@hbfs-grid/themes",
      "@hbfs-grid/base-ui",
      "@hbfs-grid/finance",
      "@hbfs-grid/export-excel",
      "@hbfs-grid/adapter-kit",
      "@hbfs-grid/adapter-rest",
      "@hbfs-grid/adapter-devextreme-datasource-loader",
      "@hbfs-grid/i18n-i18next",
      "@hbfs-grid/multi-grid"
    ]
  ],
```

- [ ] **Step 5: Run the test and confirm it passes**

Run: `bun run test -- scripts/release/changeset-config.test.ts`

Expected: PASS.

- [ ] **Step 6: Format and commit**

Run: `bun run format:write` then commit.

Commit: `chore(release): add Changesets fixed lockstep group`

### Task 3: Add the publishable-package source of truth

The gate scripts and the workflow must agree on exactly which packages publish. Centralize the "publishable" predicate (a workspace package whose `package.json` is not `private: true`).

**Files:**

- Create: `scripts/release/list-publishable-packages.ts`
- Create: `scripts/release/list-publishable-packages.test.ts`

- [ ] **Step 1: Write a failing test for the package lister**

Create `scripts/release/list-publishable-packages.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { listPublishablePackages } from "./list-publishable-packages.ts";

describe("listPublishablePackages", () => {
  it("returns all shipped @hbfs-grid packages and excludes private ones", () => {
    const pkgs = listPublishablePackages();
    const names = pkgs.map((p) => p.name).sort();

    expect(names).toContain("@hbfs-grid/core");
    expect(names).toContain("@hbfs-grid/react");
    expect(names).toContain("@hbfs-grid/adapter-kit");
    expect(names).toContain("@hbfs-grid/adapter-devextreme-datasource-loader");

    // apps are private and never publish
    expect(names).not.toContain("@hbfs-grid/examples");
    expect(names).not.toContain("@hbfs-grid/docs");
    // a package marked private:true is excluded
    expect(pkgs.every((p) => p.private !== true)).toBe(true);
  });

  it("returns absolute directories that contain a package.json", () => {
    for (const pkg of listPublishablePackages()) {
      expect(pkg.dir.startsWith("/")).toBe(true);
      expect(pkg.name.startsWith("@hbfs-grid/")).toBe(true);
    }
  });
});
```

- [ ] **Step 2: Run the test and confirm it fails**

Run: `bun run test -- scripts/release/list-publishable-packages.test.ts`

Expected: FAIL — `list-publishable-packages.ts` does not exist (module resolution error).

- [ ] **Step 3: Implement the lister**

Create `scripts/release/list-publishable-packages.ts`:

```ts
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
```

- [ ] **Step 4: Run the test and confirm it passes**

Run: `bun run test -- scripts/release/list-publishable-packages.test.ts`

Expected: PASS.

- [ ] **Step 5: Add a root `release:list` script**

In root `package.json` `scripts`, add:

```json
    "release:list": "bun scripts/release/list-publishable-packages.ts",
```

- [ ] **Step 6: Run it manually to confirm output**

Run: `bun run release:list`

Expected: one `@hbfs-grid/*` name per line, no `@hbfs-grid/examples`/`@hbfs-grid/docs`, no bare `@hbfs-grid/adapter-devextreme`.

- [ ] **Step 7: Format and commit**

Run: `bun run format:write` then commit.

Commit: `chore(release): add publishable-package source of truth`

### Task 4: Mark non-shipped packages private and confirm Part A foundation

Apps are already `private: true`. Any deferred stub (e.g. a future `@hbfs-grid/adapter-devextreme-odata`) must be `private: true` if it exists. This task confirms the publishable set is exactly the ~11 shipped packages.

**Files:**

- Modify: `scripts/release/list-publishable-packages.test.ts` (extend with the exact count assertion)

- [ ] **Step 1: Extend the lister test with an exact-count assertion**

Append to `scripts/release/list-publishable-packages.test.ts`:

```ts
describe("publishable set is exactly the shipped roster", () => {
  it("publishes exactly the 11 shipped @hbfs-grid packages", () => {
    const expected = [
      "@hbfs-grid/adapter-devextreme-datasource-loader",
      "@hbfs-grid/adapter-kit",
      "@hbfs-grid/adapter-rest",
      "@hbfs-grid/base-ui",
      "@hbfs-grid/core",
      "@hbfs-grid/export-excel",
      "@hbfs-grid/i18n-i18next",
      "@hbfs-grid/multi-grid",
      "@hbfs-grid/react",
      "@hbfs-grid/finance",
      "@hbfs-grid/themes",
    ].sort();
    expect(listPublishablePackages().map((p) => p.name).sort()).toEqual(expected);
  });
});
```

- [ ] **Step 2: Run the test**

Run: `bun run test -- scripts/release/list-publishable-packages.test.ts`

Expected: PASS if Phases 16/17 landed (kit exists; `adapter-devextreme` renamed). If any shipped package directory is still missing, the test FAILs — that is a hard gate that Part A cannot complete until the feature phases have shipped their packages. Record any missing package in the implementer's notes; do not stub it.

- [ ] **Step 3: Assert the renamed-away directory is gone**

Run:

```bash
test ! -d packages/adapter-devextreme && echo "OLD-DIR-ABSENT"
```

Expected: `OLD-DIR-ABSENT`. If the directory still exists, Phase 17's rename was not completed — stop and record the gap; Part B's metadata task assumes the new name.

- [ ] **Step 4: Commit**

Commit: `test(release): assert the publishable set is the shipped roster`

> **Part A checkpoint.** Tasks 1–4 complete the Pre-21 release foundation: scope locked, fixed group wired, bootstrap documented, publishable set verified. **Phase 21 may now proceed.** Resume Part B after Phase 21 lands.

---

# Part B — The Release (after Phase 21)

### Task 5: Add per-package publish metadata

Bring every shipped package's `package.json` up to publish-ready: `description`, `license`, `repository` (with `directory`), `homepage`, `bugs`, `author`, `keywords`, `engines`, and `publishConfig.access`. Versions stay `0.0.0` here; the release Changeset (Task 13) bumps them in lockstep to `0.1.0`. Use the locked scope from Task 1 (`@hbfs-grid`; substitute `@hbfs-grid-io` if that was the fallback).

**Files:**

- Modify: all eleven `packages/*/package.json`
- Create: `scripts/release/check-package-metadata.ts`
- Create: `scripts/release/check-package-metadata.test.ts`

- [ ] **Step 1: Write a failing metadata-gate test**

Create `scripts/release/check-package-metadata.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { checkPackageMetadata } from "./check-package-metadata.ts";

describe("checkPackageMetadata", () => {
  it("reports no problems once every shipped package has publish metadata", () => {
    expect(checkPackageMetadata()).toEqual([]);
  });
});
```

- [ ] **Step 2: Implement the metadata checker**

Create `scripts/release/check-package-metadata.ts`:

```ts
import { readFileSync } from "node:fs";
import { join } from "node:path";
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
    const manifest = JSON.parse(
      readFileSync(join(pkg.dir, "package.json"), "utf8"),
    ) as Manifest;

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
    if (manifest.repository?.directory !== `packages/${pkg.dir.split("/").at(-1)}`) {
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
```

- [ ] **Step 3: Run the test and confirm it fails**

Run: `bun run test -- scripts/release/check-package-metadata.test.ts`

Expected: FAIL — every package is missing `description`, `license`, `keywords`, `engines`, `repository`, `bugs`, `publishConfig` (many problems listed).

- [ ] **Step 4: Add metadata to `packages/core/package.json`**

Insert these fields after `"version": "0.0.0",` (keep existing `files`/`type`/`sideEffects`/`exports`/`scripts`):

```json
  "description": "Framework-agnostic, headless data-grid contracts and runtime for large datasets and finance workflows.",
  "keywords": [
    "hbfs-grid",
    "data-grid",
    "headless",
    "table",
    "virtualization",
    "account",
    "typescript"
  ],
  "license": "MIT",
  "author": "hbfs-grid contributors",
  "homepage": "https://github.com/hbfs-grid-io/hbfs-grid#readme",
  "repository": {
    "type": "git",
    "url": "git+https://github.com/hbfs-grid-io/hbfs-grid.git",
    "directory": "packages/core"
  },
  "bugs": {
    "url": "https://github.com/hbfs-grid-io/hbfs-grid/issues"
  },
  "engines": {
    "node": ">=20.0.0"
  },
  "publishConfig": {
    "access": "public"
  },
```

> If the repo's real GitHub slug differs from `hbfs-grid-io/hbfs-grid`, substitute it consistently across all packages and the root README. There is no git remote configured yet (verified); the slug is recorded in `docs/RELEASING.md` and must match the trusted-publisher config from Task 1.

- [ ] **Step 5: Add the same block (with per-package `description`/`keywords`/`directory`) to the remaining ten packages**

For each, copy the block from Step 4 and change `description`, `keywords` (add the package's distinctive terms), and `repository.directory`:

- `packages/react/package.json` → `directory: "packages/react"`; description: `"React shell for hbfs-grid: structural-CSS-only rendering with neutral slots, hooks, and events. Peer-deps React only."`
- `packages/themes/package.json` → `directory: "packages/themes"`; description: `"Standalone visual themes, density, and print CSS for hbfs-grid."`
- `packages/base-ui/package.json` → `directory: "packages/base-ui"`; description: `"BaseUI-backed default controls for hbfs-grid (column menus, dialogs, toolbars). Optional battery."`
- `packages/finance/package.json` → `directory: "packages/finance"`; description: `"Account-focused presentational cells and column builders for hbfs-grid (status, confidence, delta)."`
- `packages/export-excel/package.json` → `directory: "packages/export-excel"`; description: `"Excel (XLSX) export for hbfs-grid via ExcelJS. Optional battery (ExcelJS peer dependency)."`
- `packages/adapter-kit/package.json` → `directory: "packages/adapter-kit"`; description: `"Authoring kit for hbfs-grid adapters: createCallbackAdapter, base plumbing, and a re-exported capability-gated contract suite."`
- `packages/adapter-rest/package.json` → `directory: "packages/adapter-rest"`; description: `"Generic REST adapter for hbfs-grid, built on @hbfs-grid/adapter-kit."`
- `packages/adapter-devextreme-datasource-loader/package.json` → `directory: "packages/adapter-devextreme-datasource-loader"`; description: `"DevExtreme DataSourceLoader (loadOptions-over-HTTP) adapter for hbfs-grid, built on @hbfs-grid/adapter-kit."`
- `packages/i18n-i18next/package.json` → `directory: "packages/i18n-i18next"`; description: `"i18next bridge for hbfs-grid: syncs messages and locale. Optional battery (i18next peer dependency)."`
- `packages/multi-grid/package.json` → `directory: "packages/multi-grid"`; description: `"Cross-grid coordination for hbfs-grid finance views (paired highlight, scroll sync)."`

- [ ] **Step 6: Add the missing runtime dependency declarations**

Verified-missing declarations the published graph needs (current `package.json`s under-declare these):

- `packages/finance/package.json` — add a `dependencies` block (finance peer-deps core+react per the roster):
  ```json
  "peerDependencies": {
    "@hbfs-grid/core": "workspace:*",
    "@hbfs-grid/react": "workspace:*",
    "react": "^19.0.0",
    "react-dom": "^19.0.0"
  },
  ```
- `packages/multi-grid/package.json` — add (multi-grid peer-deps core+react):
  ```json
  "peerDependencies": {
    "@hbfs-grid/core": "workspace:*",
    "@hbfs-grid/react": "workspace:*",
    "react": "^19.0.0",
    "react-dom": "^19.0.0"
  },
  ```
- `packages/export-excel/package.json` — add `@hbfs-grid/core` to deps (it imports core types):
  ```json
  "dependencies": {
    "@hbfs-grid/core": "workspace:*"
  },
  ```
- `packages/adapter-kit/package.json`, `packages/adapter-rest/package.json`, `packages/adapter-devextreme-datasource-loader/package.json`, `packages/i18n-i18next/package.json` — confirm `"@hbfs-grid/core": "workspace:*"` is in `dependencies`; add it if absent (adapters depend on core types; the i18next bridge depends on the core messages contract).

> Changesets rewrites `workspace:*` to the concrete published version on `changeset publish`, so `workspace:*` is correct in source. If a package genuinely imports nothing from core at runtime (types-only), it may be a `peerDependency` instead — match what the package's `src/index.ts` actually imports. Record any package where the import graph is unclear in the gaps list rather than guessing.

- [ ] **Step 7: Run the metadata test and confirm it passes**

Run: `bun run test -- scripts/release/check-package-metadata.test.ts`

Expected: PASS (`checkPackageMetadata()` returns `[]`).

- [ ] **Step 8: Add the `check:metadata` script and confirm typecheck/build still pass**

In root `package.json` `scripts`, add:

```json
    "check:metadata": "bun scripts/release/check-package-metadata.ts",
```

Run: `bun run check:metadata && bun run typecheck`

Expected: `package metadata OK`, then a clean typecheck.

- [ ] **Step 9: Format and commit**

Run: `bun run format:write` then commit.

Commit: `chore(release): add publish metadata to all shipped packages`

### Task 6: Add the peer-dependency boundary gate

Assert no neutral required-path package (`@hbfs-grid/core`, `@hbfs-grid/react`) declares a design-system/vendor dependency (BaseUI, ExcelJS, i18next, DevExtreme) in its `dependencies` or `peerDependencies`. This is the release gate the design calls out under "Peer-dep boundary as a release gate."

**Files:**

- Create: `scripts/release/check-peer-boundary.ts`
- Create: `scripts/release/check-peer-boundary.test.ts`

- [ ] **Step 1: Write a failing test for the boundary gate**

Create `scripts/release/check-peer-boundary.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { checkPeerBoundary } from "./check-peer-boundary.ts";

describe("checkPeerBoundary", () => {
  it("reports no violations: neutral packages pull no vendor deps", () => {
    expect(checkPeerBoundary()).toEqual([]);
  });
});
```

- [ ] **Step 2: Implement the gate**

Create `scripts/release/check-peer-boundary.ts`:

```ts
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
    const manifest = JSON.parse(
      readFileSync(join(pkg.dir, "package.json"), "utf8"),
    ) as Manifest;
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
```

- [ ] **Step 3: Run the test and confirm it passes (no violations exist)**

Run: `bun run test -- scripts/release/check-peer-boundary.test.ts`

Expected: PASS — `@hbfs-grid/core` declares no deps; `@hbfs-grid/react` peer-deps React only. (This test passes immediately because the boundary already holds; it is a *regression guard* that fails the moment a future edit slips a vendor dep into the neutral path.)

- [ ] **Step 4: Prove the gate bites (temporary negative check)**

Temporarily add `"@base-ui/react": "^1.4.1"` to `packages/react/package.json` `peerDependencies`, run `bun run test -- scripts/release/check-peer-boundary.test.ts`, confirm it FAILs with the violation message, then revert the edit and re-run to confirm PASS.

- [ ] **Step 5: Add the `check:peer-boundary` script**

In root `package.json` `scripts`, add:

```json
    "check:peer-boundary": "bun scripts/release/check-peer-boundary.ts",
```

- [ ] **Step 6: Run it and commit**

Run: `bun run check:peer-boundary` (expect `peer-dependency boundary OK`), `bun run format:write`, then commit.

Commit: `chore(release): gate the neutral peer-dependency boundary`

### Task 7: Add the publint + attw type/packaging gate

Run `publint` (packaging correctness) and `@arethetypeswrong/cli` (type-resolution correctness) over each publishable package's built `dist`. This catches broken `exports` maps, missing type entry points, and ESM/CJS resolution traps before publish.

**Files:**

- Create: `scripts/release/run-publint.ts`
- Modify: root `package.json` (add `publint` + `@arethetypeswrong/cli` devDeps + scripts)

- [ ] **Step 1: Add the tooling devDependencies**

In root `package.json` `devDependencies`, add:

```json
    "@arethetypeswrong/cli": "^0.18.0",
    "publint": "^0.3.0",
```

Run: `bun install`

Expected: both tools install; `bun.lock` updates.

- [ ] **Step 2: Implement the gate runner**

Create `scripts/release/run-publint.ts`:

```ts
import { spawnSync } from "node:child_process";
import { listPublishablePackages } from "./list-publishable-packages.ts";

const run = (command: string, args: readonly string[], cwd: string): boolean => {
  const result = spawnSync(command, args, { cwd, stdio: "inherit" });
  return result.status === 0;
};

let failed = false;
for (const pkg of listPublishablePackages()) {
  process.stdout.write(`\n=== ${pkg.name} ===\n`);
  // publint validates the published file layout + exports map.
  if (!run("bunx", ["publint", "--strict"], pkg.dir)) failed = true;
  // attw validates that the published types resolve under node16/bundler.
  if (!run("bunx", ["@arethetypeswrong/cli", "--pack", "--profile", "node16"], pkg.dir)) {
    failed = true;
  }
}

if (failed) {
  process.stderr.write("\npublint/attw gate FAILED\n");
  process.exit(1);
}
process.stdout.write("\npublint/attw gate OK\n");
```

- [ ] **Step 3: Add the `publint`, `attw`, and combined scripts**

In root `package.json` `scripts`, add:

```json
    "publint": "bun scripts/release/run-publint.ts",
```

- [ ] **Step 4: Build, then run the gate**

Run: `bun run build && bun run publint`

Expected: the gate prints each package and ends with `publint/attw gate OK`. If a package reports a problem (e.g. a missing `types` condition or an unresolved subpath), fix that package's `exports`/`files` and re-run. Record any package that needs a non-obvious `exports` change in the gaps list.

> The `@hbfs-grid/core` `./testing` subpath and `@hbfs-grid/react` `./styles.css` subpath are real export conditions (verified in their `package.json`s); `publint --strict` will validate both. The kit's `@hbfs-grid/adapter-kit/testing` subpath (created in Phase 16) is also validated here.

- [ ] **Step 5: Format and commit**

Run: `bun run format:write` then commit.

Commit: `chore(release): add publint + attw packaging gate`

### Task 8: Add the fresh-tarball install smoke gate

Pack each publishable package with `npm pack`, install all the resulting tarballs in a throwaway temp directory, and import each package's entry point — proving a real consumer can install and import the published artifacts (not the workspace symlinks).

**Files:**

- Create: `scripts/release/smoke-install.ts`
- Modify: root `package.json` (add `smoke-install` script)

- [ ] **Step 1: Implement the smoke-install script**

Create `scripts/release/smoke-install.ts`:

```ts
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listPublishablePackages } from "./list-publishable-packages.ts";

const sh = (command: string, args: readonly string[], cwd: string): void => {
  const result = spawnSync(command, args, { cwd, stdio: "inherit" });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed in ${cwd}`);
  }
};

const main = (): void => {
  const packages = listPublishablePackages();
  const workdir = mkdtempSync(join(tmpdir(), "hbfs-grid-smoke-"));
  process.stdout.write(`smoke dir: ${workdir}\n`);

  // 1. Pack each package into the temp dir; collect tarball paths.
  const tarballs: string[] = [];
  for (const pkg of packages) {
    sh("npm", ["pack", "--pack-destination", workdir], pkg.dir);
  }
  for (const file of readdirSync(workdir)) {
    if (file.endsWith(".tgz")) tarballs.push(join(workdir, file));
  }

  // 2. A minimal ESM consumer project so `node` resolves bare specifiers.
  writeFileSync(
    join(workdir, "package.json"),
    `${JSON.stringify({ name: "hbfs-grid-smoke-consumer", private: true, type: "module" }, null, 2)}\n`,
  );

  // 3. Install every packed tarball plus the React peers, in the temp dir.
  sh(
    "npm",
    ["install", "--no-package-lock", "--no-save", "react", "react-dom", ...tarballs],
    workdir,
  );

  // 4. Import each package entry from the installed copy.
  const importLines = packages.map((pkg) => `await import(${JSON.stringify(pkg.name)});`);
  const smokeEntry = join(workdir, "smoke.mjs");
  writeFileSync(smokeEntry, `${importLines.join("\n")}\nconsole.log("smoke import OK");\n`);
  sh("node", [smokeEntry], workdir);

  process.stdout.write("fresh-tarball install smoke OK\n");
};

main();
```

> Note on imports: `@hbfs-grid/react`, `@hbfs-grid/base-ui`, `@hbfs-grid/finance`, `@hbfs-grid/multi-grid` are ESM that import `react`/`react-dom` at module load only if their entry has top-level React imports. The smoke installs `react`/`react-dom` into the temp project so `await import("@hbfs-grid/react")` resolves its peers. Packages whose entry is pure type re-exports import cleanly with no runtime peers. If a particular package's top-level import requires a peer not installed here (e.g. `exceljs`, `i18next`, `@base-ui/react`), add that peer to the install list in Step 1 of this task and record it in the gaps list — the smoke only needs the import to resolve, not to execute feature code.

- [ ] **Step 2: Add the `smoke-install` script**

In root `package.json` `scripts`, add:

```json
    "smoke-install": "bun scripts/release/smoke-install.ts",
```

- [ ] **Step 3: Build then run the smoke**

Run: `bun run build && bun run smoke-install`

Expected: ends with `smoke import OK` then `fresh-tarball install smoke OK`. If an import throws on a missing peer, add the peer to the install list (per the note) and re-run. Record persistent failures in the gaps list.

- [ ] **Step 4: Commit**

Run: `bun run format:write` then commit.

Commit: `chore(release): add fresh-tarball install smoke gate`

### Task 9: Compose the `release:gate` and `release` scripts

Wire the gates into one `release:gate` command and a `bun run release` script that runs the gate then publishes. Local `release` is the manual escape hatch; CI uses the same gate then `changeset publish`.

**Files:**

- Modify: root `package.json` (add `release:gate`, `release`, `changeset:status`)
- Create: `scripts/release/release-scripts.test.ts`

- [ ] **Step 1: Write a failing test asserting the release scripts exist and compose the gate**

Create `scripts/release/release-scripts.test.ts`:

```ts
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const repoRoot = join(import.meta.dirname, "..", "..");
const scripts = (JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")) as {
  scripts: Record<string, string>;
}).scripts;

describe("release scripts", () => {
  it("defines release:gate composing every gate", () => {
    const gate = scripts["release:gate"] ?? "";
    expect(gate).toContain("check:metadata");
    expect(gate).toContain("check:peer-boundary");
    expect(gate).toContain("publint");
    expect(gate).toContain("smoke-install");
  });

  it("defines release running the gate then changeset publish", () => {
    const release = scripts["release"] ?? "";
    expect(release).toContain("release:gate");
    expect(release).toContain("changeset publish");
  });

  it("defines a changeset:status dry-run", () => {
    expect(scripts["changeset:status"] ?? "").toContain("changeset status");
  });
});
```

- [ ] **Step 2: Run the test and confirm it fails**

Run: `bun run test -- scripts/release/release-scripts.test.ts`

Expected: FAIL — `release:gate`/`release`/`changeset:status` not defined yet.

- [ ] **Step 3: Add the composed scripts**

In root `package.json` `scripts`, add:

```json
    "changeset:status": "changeset status --verbose",
    "release:gate": "bun run build && bun run check:metadata && bun run check:peer-boundary && bun run publint && bun run smoke-install && bun run test:browser:dist",
    "release": "bun run release:gate && changeset publish",
```

> `test:browser:dist` (already defined; verified) runs the dist Playwright suite against the package `dist` exports — the design's "dist Playwright suite" release gate. `changeset publish` reads `.changeset/config.json` `access: "public"` and publishes every changed package in the fixed group.

- [ ] **Step 4: Run the test and confirm it passes**

Run: `bun run test -- scripts/release/release-scripts.test.ts`

Expected: PASS.

- [ ] **Step 5: Dry-run the gate locally (no publish)**

Run: `bun run release:gate`

Expected: build, metadata, peer-boundary, publint/attw, smoke-install, and the dist Playwright suite all pass. Do **not** run the full `release` script locally — publishing happens in CI over OIDC.

- [ ] **Step 6: Format and commit**

Run: `bun run format:write` then commit.

Commit: `chore(release): compose release:gate and release scripts`

### Task 10: Add the tokenless Trusted Publishing release workflow

Create `.github/workflows/release.yml`: on push to `main`, run the gate, then either open/update the Changesets "Version Packages" PR or, when a release commit lands, publish over OIDC — **no `NPM_TOKEN`, no `--provenance` flag** (provenance auto-generates for eligible public packages when `id-token: write` is set).

**Files:**

- Create: `.github/workflows/release.yml`
- Create: `scripts/release/release-workflow.test.ts`

- [ ] **Step 1: Write a failing test asserting the workflow's tokenless OIDC shape**

Create `scripts/release/release-workflow.test.ts`:

```ts
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const repoRoot = join(import.meta.dirname, "..", "..");
const workflow = readFileSync(
  join(repoRoot, ".github", "workflows", "release.yml"),
  "utf8",
);

describe("release workflow", () => {
  it("requests OIDC + contents write permissions", () => {
    expect(workflow).toContain("id-token: write");
    expect(workflow).toContain("contents: write");
  });

  it("is tokenless: no NPM_TOKEN and no --provenance flag", () => {
    expect(workflow).not.toContain("NPM_TOKEN");
    expect(workflow).not.toContain("--provenance");
  });

  it("pins Node 24 so npm satisfies the trusted-publishing floor", () => {
    expect(workflow).toContain("node-version: 24");
  });

  it("runs the release gate and changeset publish", () => {
    expect(workflow).toContain("release:gate");
    expect(workflow).toContain("changeset");
  });
});
```

- [ ] **Step 2: Run the test and confirm it fails**

Run: `bun run test -- scripts/release/release-workflow.test.ts`

Expected: FAIL — `.github/workflows/release.yml` does not exist (read error).

- [ ] **Step 3: Author the workflow**

Create `.github/workflows/release.yml`:

```yaml
name: Release

on:
  push:
    branches:
      - main

concurrency:
  group: release-${{ github.ref }}
  cancel-in-progress: false

permissions:
  contents: write
  id-token: write
  pull-requests: write

jobs:
  release:
    runs-on: ubuntu-latest
    steps:
      - name: Checkout
        uses: actions/checkout@v4

      - name: Setup Node 24
        uses: actions/setup-node@v4
        with:
          node-version: 24
          registry-url: https://registry.npmjs.org

      - name: Verify npm satisfies the trusted-publishing floor
        run: |
          npm --version
          node -e "const [maj,min]=process.versions.npm.split('.').map(Number); if (maj<11 || (maj===11 && min<5)) { throw new Error('npm >= 11.5.1 required for tokenless trusted publishing'); }"

      - name: Setup Bun
        uses: oven-sh/setup-bun@v2
        with:
          bun-version: latest

      - name: Install dependencies
        run: bun install --frozen-lockfile

      - name: Install Playwright browsers
        run: bunx playwright install --with-deps chromium

      - name: Run release gate
        run: bun run release:gate

      - name: Create release PR or publish
        uses: changesets/action@v1
        with:
          version: bun run changeset version
          publish: npm exec changeset publish
        env:
          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
```

> Notes encoded above and verified against the design: `id-token: write` enables OIDC trusted publishing; `contents: write` lets the Changesets action push the version PR/tags. There is **no `NPM_TOKEN` env** and **no `--provenance` flag** — provenance is automatic for eligible public packages under OIDC. The publish runs `changeset publish` via `npm exec` so it uses the Node-24 npm (≥ 11.5.1). The release gate (build + publint/attw + smoke + dist Playwright) runs before any publish. Docs site deploy is **not** here — it lives in a separate Phase-21-owned workflow.

- [ ] **Step 4: Run the test and confirm it passes**

Run: `bun run test -- scripts/release/release-workflow.test.ts`

Expected: PASS.

- [ ] **Step 5: Validate the workflow YAML parses**

Run:

```bash
bunx --yes js-yaml .github/workflows/release.yml > /dev/null && echo "YAML-OK"
```

Expected: `YAML-OK` (valid YAML; no parse error).

- [ ] **Step 6: Format and commit**

Run: `bun run format:write` then commit.

Commit: `ci(release): add tokenless trusted-publishing workflow`

### Task 11: Add the CI changeset-status dry-run on PRs

Extend the existing CI workflow with a job that fails a PR which changes package source but carries no Changeset, so contributors cannot land a public-API change without recording a version bump.

**Files:**

- Modify: `.github/workflows/ci.yml`
- Create: `scripts/release/ci-changeset-status.test.ts`

- [ ] **Step 1: Write a failing test asserting CI runs `changeset status` against `main`**

Create `scripts/release/ci-changeset-status.test.ts`:

```ts
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const repoRoot = join(import.meta.dirname, "..", "..");
const ci = readFileSync(join(repoRoot, ".github", "workflows", "ci.yml"), "utf8");

describe("ci workflow", () => {
  it("runs a changeset status dry-run against the base branch", () => {
    expect(ci).toContain("changeset status");
    expect(ci).toContain("--since=origin/main");
  });
});
```

- [ ] **Step 2: Run the test and confirm it fails**

Run: `bun run test -- scripts/release/ci-changeset-status.test.ts`

Expected: FAIL — the existing `ci.yml` has no `changeset status` step.

- [ ] **Step 3: Add the dry-run step to `.github/workflows/ci.yml`**

After the existing `Build` step (verified to be the last step before the Playwright check), add a fetch of the base branch and the status check. Insert before `- name: Check Playwright install`:

```yaml
      - name: Fetch base branch for changeset status
        if: github.event_name == 'pull_request'
        run: git fetch origin main --depth=1

      - name: Changeset status (dry-run)
        if: github.event_name == 'pull_request'
        run: bun run changeset:status -- --since=origin/main
```

> `changeset status --since=origin/main` exits non-zero only when changed packages lack a covering Changeset, turning "forgot the changeset" into a red PR. It is PR-only (`main` pushes are the release trigger, handled by `release.yml`).

- [ ] **Step 4: Run the test and confirm it passes**

Run: `bun run test -- scripts/release/ci-changeset-status.test.ts`

Expected: PASS.

- [ ] **Step 5: Validate the CI YAML parses**

Run:

```bash
bunx --yes js-yaml .github/workflows/ci.yml > /dev/null && echo "YAML-OK"
```

Expected: `YAML-OK`.

- [ ] **Step 6: Commit**

Run: `bun run format:write` then commit.

Commit: `ci: add changeset-status dry-run on pull requests`

### Task 12: Add governance files — CONTRIBUTING, SECURITY, CODEOWNERS

**Files:**

- Create: `CONTRIBUTING.md`
- Create: `SECURITY.md`
- Create: `.github/CODEOWNERS`
- Create: `scripts/release/governance-files.test.ts`

- [ ] **Step 1: Write a failing test asserting the governance files exist with required content**

Create `scripts/release/governance-files.test.ts`:

```ts
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const repoRoot = join(import.meta.dirname, "..", "..");
const read = (rel: string): string => readFileSync(join(repoRoot, rel), "utf8");

describe("governance files", () => {
  it("CONTRIBUTING describes the install -> test -> changeset flow", () => {
    const text = read("CONTRIBUTING.md");
    expect(text).toContain("bun install");
    expect(text).toContain("bun run test");
    expect(text).toContain("bun run changeset");
  });

  it("SECURITY states a private reporting channel", () => {
    expect(read("SECURITY.md").toLowerCase()).toContain("report");
  });

  it("CODEOWNERS exists and assigns a default owner", () => {
    expect(existsSync(join(repoRoot, ".github", "CODEOWNERS"))).toBe(true);
    expect(read(".github/CODEOWNERS")).toContain("*");
  });
});
```

- [ ] **Step 2: Run the test and confirm it fails**

Run: `bun run test -- scripts/release/governance-files.test.ts`

Expected: FAIL — none of the three files exist.

- [ ] **Step 3: Create `CONTRIBUTING.md`**

```markdown
# Contributing to hbfs-grid

Thanks for helping build hbfs-grid. This is a Bun-workspace TypeScript monorepo.

## Setup

```bash
bun install
```

## Develop

- `bun run lint` — oxlint (warnings denied)
- `bun run format:write` — apply oxfmt formatting
- `bun run typecheck` — project references via `tsgo -b`
- `bun run test` — Vitest unit + contract tests
- `bun run test:browser` — Playwright against `apps/examples`
- `bun run build` — build packages with tsdown
- `bun run ci` — lint + typecheck + test + build

## The change flow

1. Branch off `main`.
2. Make your change, with tests (TDD: failing test first). Keep commits scoped and use [Conventional Commits](https://www.conventionalcommits.org/) (e.g. `feat(core): ...`, `fix(react): ...`).
3. Run `bun run test` and `bun run typecheck`.
4. **Add a Changeset** whenever you change package behavior or a public API:
   ```bash
   bun run changeset
   ```
   Pick the affected packages and a bump. All `@hbfs-grid/*` packages release in lockstep (see `docs/RELEASING.md`), so a single changeset versions the whole set.
5. Open a PR. CI runs lint/typecheck/test/build and a `changeset status` dry-run; a package change without a changeset turns the PR red.

## Architecture

Respect the ADRs in `docs/adr` and the plans in `docs/plans` before changing architecture. `@hbfs-grid/core` and `@hbfs-grid/react` are the neutral required path and must never depend on a design-system or vendor package — the release gate enforces this.
```

- [ ] **Step 4: Create `SECURITY.md`**

```markdown
# Security Policy

## Supported versions

hbfs-grid is pre-1.0. Security fixes target the latest published `0.x` release.

## Reporting a vulnerability

Please report security issues privately. Use GitHub's **"Report a vulnerability"** (Security Advisories) on this repository, or email the maintainers at `security@hbfs-grid.dev`. Do **not** open a public issue for an undisclosed vulnerability.

We aim to acknowledge a report within 5 business days and to ship a fix or mitigation in a coordinated release. Once a fix is published we will credit reporters who wish to be named.
```

> If the project has a different reporting email, substitute it. The literal address is non-load-bearing; the private-channel instruction is what matters.

- [ ] **Step 5: Create `.github/CODEOWNERS`**

```
# Default owners for everything in the repo.
*                                   @hbfs-grid-io/maintainers

# Release tooling and governance require maintainer review.
/.github/workflows/release.yml      @hbfs-grid-io/maintainers
/.changeset/config.json             @hbfs-grid-io/maintainers
/scripts/release/                   @hbfs-grid-io/maintainers
/docs/adr/                          @hbfs-grid-io/maintainers
```

> Substitute the real GitHub team/owner handle for `@hbfs-grid-io/maintainers` if it differs (match the slug recorded in `docs/RELEASING.md`).

- [ ] **Step 6: Run the test and confirm it passes**

Run: `bun run test -- scripts/release/governance-files.test.ts`

Expected: PASS.

- [ ] **Step 7: Commit**

Run: `bun run format:write` then commit.

Commit: `docs(release): add CONTRIBUTING, SECURITY, and CODEOWNERS`

### Task 13: Write the per-package and root READMEs with tier framing

Replace the Phase-0 skeleton READMEs with real tier-framed READMEs (purpose, tier, install, minimal example, docs link), and rewrite the root README's package map into required-neutral vs optional-battery groups.

**Files:**

- Modify: all eleven `packages/*/README.md`
- Modify: `README.md` (root)
- Create: `scripts/release/readme-tier.test.ts`

- [ ] **Step 1: Write a failing test asserting every shipped README states its tier and the root README groups by tier**

Create `scripts/release/readme-tier.test.ts`:

```ts
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { listPublishablePackages } from "./list-publishable-packages.ts";

const repoRoot = join(import.meta.dirname, "..", "..");

const TIER_TERMS = ["Required neutral", "Optional UI default", "Optional adapter", "Optional integration"];

describe("README tier framing", () => {
  it("every shipped package README declares a tier and an install snippet", () => {
    for (const pkg of listPublishablePackages()) {
      const text = readFileSync(join(pkg.dir, "README.md"), "utf8");
      expect(text, `${pkg.name} README must name its tier`).toEqual(
        expect.stringMatching(new RegExp(TIER_TERMS.join("|"))),
      );
      expect(text, `${pkg.name} README must include an install snippet`).toContain(pkg.name);
      expect(text).not.toContain("Phase 0 contains only the package skeleton");
    }
  });

  it("root README groups required-neutral vs optional-battery", () => {
    const root = readFileSync(join(repoRoot, "README.md"), "utf8");
    expect(root).toContain("Required, neutral core");
    expect(root).toContain("Optional");
    expect(root).not.toContain("@hbfs-grid/adapter-devextreme`"); // no bare-name renamed-away package
  });
});
```

- [ ] **Step 2: Run the test and confirm it fails**

Run: `bun run test -- scripts/release/readme-tier.test.ts`

Expected: FAIL — READMEs are the Phase-0 skeleton; root README lists the stale bare `@hbfs-grid/adapter-devextreme`.

- [ ] **Step 3: Rewrite `packages/core/README.md`**

```markdown
# @hbfs-grid/core

**Tier: Required neutral core.** Framework-agnostic, headless grid contracts and runtime. Peer-deps nothing — this is the pure-logic foundation every other `@hbfs-grid/*` package builds on.

## Install

```sh
npm install @hbfs-grid/core
```

## Minimal example

```ts
import { createGrid, InMemoryAdapter } from "@hbfs-grid/core";

const adapter = new InMemoryAdapter({ rows: [{ id: "1", amount: 42 }] });
const grid = createGrid({ adapter, getRowId: (row) => row.id });
grid.start();
```

## Docs

See the [hbfs-grid documentation](https://hbfs-grid-io.github.io/hbfs-grid/) and the [headless vs batteries-included](https://hbfs-grid-io.github.io/hbfs-grid/concepts/headless-vs-batteries/) guide.
```

> If `createGrid`/`InMemoryAdapter` import names differ from the real `packages/core/src/index.ts` exports, use the actual exported names. Verify with `grep -n "export" packages/core/src/index.ts` before writing the snippet, and record any mismatch in the gaps list rather than shipping a wrong import.

- [ ] **Step 4: Rewrite the remaining ten package READMEs with the same shape (tier line, install, minimal example, docs link)**

Use these tier lines and one-paragraph purposes; keep install + a minimal, real-import example + the docs link:

- `packages/react/README.md` — **Tier: Required neutral core.** React shell (structural CSS only; peer-deps React, never BaseUI). *Keep the existing "React Compiler Policy" section.* Example imports the grid component from `@hbfs-grid/react` plus `@hbfs-grid/react/styles.css`.
- `packages/themes/README.md` — **Tier: Optional UI default.** Standalone themes/density/print CSS. Example imports `@hbfs-grid/themes/light.css`.
- `packages/base-ui/README.md` — **Tier: Optional UI default.** BaseUI-backed controls (peer: `@base-ui/react`). Example mounts a BaseUI-backed slot.
- `packages/finance/README.md` — **Tier: Optional UI default.** Finance cells + column builders. Example uses a `defineStatusColumn`-style builder (use the real exported name).
- `packages/export-excel/README.md` — **Tier: Optional integration.** XLSX export (peer: `exceljs`). Example builds a workbook from an `ExportRequest`.
- `packages/adapter-kit/README.md` — **Tier: Optional adapter.** Authoring kit + `createCallbackAdapter`; suite re-exported from `@hbfs-grid/adapter-kit/testing`. Example wraps a function in `createCallbackAdapter`.
- `packages/adapter-rest/README.md` — **Tier: Optional adapter.** REST adapter on the kit. Example creates a REST adapter with a base URL.
- `packages/adapter-devextreme-datasource-loader/README.md` — **Tier: Optional adapter.** DevExtreme DataSourceLoader (loadOptions-over-HTTP) on the kit. Example creates the adapter against an HTTP store. *Keep/add the migration note from Phase 17.*
- `packages/i18n-i18next/README.md` — **Tier: Optional integration.** i18next bridge (peer: `i18next`). Example calls `bindGridToI18next(api, i18n)`.
- `packages/multi-grid/README.md` — **Tier: Optional integration.** Cross-grid coordination (peer-deps core+react). Example wraps two grids in `createMultiGrid`.

> For each example snippet, verify the real exported symbol names against the package's `src/index.ts` (`grep -n "export" packages/<pkg>/src/index.ts`). Where the exact public symbol cannot be confirmed without reading the package, write the install + tier + docs link and a one-line prose description of the entry point, and record the unverifiable symbol in the gaps list — do not invent an export name.

- [ ] **Step 5: Rewrite the root `README.md` package map**

Replace the `## Packages` table with tier-grouped tables and update the intro line (drop the "preparing the Phase 3 React rendering shell" sentence — the project is releasing 0.1.0):

```markdown
# hbfs-grid

`hbfs-grid` is an opinionated, framework-agnostic TypeScript data-grid for large datasets and finance workflows. It is usable **fully headless** (`@hbfs-grid/core` + `@hbfs-grid/react`) with **optional batteries** for default UI, themes, adapters, and integrations.

## Packages

### Required, neutral core

| Package | Purpose |
| --- | --- |
| `@hbfs-grid/core` | Framework-agnostic grid contracts and runtime. |
| `@hbfs-grid/react` | React shell: structural CSS only, neutral slots/hooks/events. Peer-deps React. |

### Optional UI defaults

| Package | Purpose |
| --- | --- |
| `@hbfs-grid/base-ui` | BaseUI-backed default controls (menus, dialogs, toolbars). |
| `@hbfs-grid/themes` | Visual themes, density, and print CSS. |
| `@hbfs-grid/finance` | Finance cells and column builders. |

### Optional adapters

| Package | Purpose |
| --- | --- |
| `@hbfs-grid/adapter-kit` | Adapter authoring kit + `createCallbackAdapter` + contract suite. |
| `@hbfs-grid/adapter-rest` | Generic REST adapter, built on the kit. |
| `@hbfs-grid/adapter-devextreme-datasource-loader` | DevExtreme DataSourceLoader (loadOptions-over-HTTP) adapter. |

### Optional integrations

| Package | Purpose |
| --- | --- |
| `@hbfs-grid/export-excel` | Excel (XLSX) export via ExcelJS. |
| `@hbfs-grid/i18n-i18next` | i18next bridge for messages and locale. |
| `@hbfs-grid/multi-grid` | Cross-grid coordination for finance views. |
```

Then keep the existing `## Apps`, `## Commands`, and `## Architecture` sections (the Architecture section may add a link to `docs/RELEASING.md`).

- [ ] **Step 6: Run the test and confirm it passes**

Run: `bun run test -- scripts/release/readme-tier.test.ts`

Expected: PASS.

- [ ] **Step 7: Format and commit**

Run: `bun run format:write` then commit.

Commit: `docs(release): tier-frame package and root READMEs`

### Task 14: DoD — docs section, INDEX update, and the release Changeset

**Files:**

- Create: `apps/docs/src/content/releasing.md` (match the docs collection's path/extension used by Phase 21; if Phase 21 uses `.mdx` or a different `content/` subfolder, place it there)
- Modify: `docs/plans/INDEX.md`
- Create: `.changeset/phase-twenty-two-release-prep.md`

- [ ] **Step 1: Add the docs section**

Create `apps/docs/src/content/releasing.md` (a docs page, doubling as the human-facing summary of `docs/RELEASING.md`):

```markdown
---
title: Releasing & versioning
---

# Releasing & versioning

hbfs-grid ships all `@hbfs-grid/*` packages together at the same version (**fixed lockstep**, currently `0.x`). A single Changeset versions the whole set.

## How a release happens

1. Each feature PR carries a Changeset (`bun run changeset`).
2. Merging PRs accumulates changesets; the Changesets bot opens a **"Version Packages"** PR that bumps every package in lockstep and updates changelogs.
3. Merging that PR triggers the release workflow, which runs the **release gate** (build + `publint` + `@arethetypeswrong/cli` + a fresh-tarball install smoke + the dist Playwright suite) and then publishes to npm over **tokenless Trusted Publishing** (GitHub Actions OIDC — no npm token, provenance auto-generated).

## Package tiers

- **Required, neutral core:** `@hbfs-grid/core`, `@hbfs-grid/react` — never depend on a design-system/vendor package (enforced by a release gate).
- **Optional batteries:** UI defaults (`@hbfs-grid/base-ui`, `@hbfs-grid/themes`, `@hbfs-grid/finance`), adapters (`@hbfs-grid/adapter-kit`, `@hbfs-grid/adapter-rest`, `@hbfs-grid/adapter-devextreme-datasource-loader`), and integrations (`@hbfs-grid/export-excel`, `@hbfs-grid/i18n-i18next`, `@hbfs-grid/multi-grid`).

See [`docs/RELEASING.md`](https://github.com/hbfs-grid-io/hbfs-grid/blob/main/docs/RELEASING.md) for the maintainer runbook.
```

- [ ] **Step 2: Confirm the docs build picks up the page**

Run: `bun --cwd apps/docs run build`

Expected: a clean Astro build that includes the new page. If Phase 21's content collection schema requires extra frontmatter (e.g. `description`, `order`), add it to match the schema and re-run. Record any schema mismatch in the gaps list.

- [ ] **Step 3: Update `docs/plans/INDEX.md`**

- In the status table, set the **Release foundation (pre-21)** row's "Plan" column to checked and link this file.
- In the status table, set **Phase 22 — Release prep**'s "Plan" column to checked and link this file.
- Under the `## Phase 22 — Release prep` heading, update **Plan file:** to `[2026-06-02-phase-22-release-prep.md](./2026-06-02-phase-22-release-prep.md)` and correct the stale "9 v1 packages" / `NPM_TOKEN` language to: fixed-lockstep ~11 packages via tokenless Trusted Publishing (OIDC), gate = dist Playwright + publint + attw + fresh-tarball smoke.

- [ ] **Step 4: Add the release Changeset**

Create `.changeset/phase-twenty-two-release-prep.md`:

```markdown
---
"@hbfs-grid/core": minor
"@hbfs-grid/react": minor
"@hbfs-grid/themes": minor
"@hbfs-grid/base-ui": minor
"@hbfs-grid/finance": minor
"@hbfs-grid/export-excel": minor
"@hbfs-grid/adapter-kit": minor
"@hbfs-grid/adapter-rest": minor
"@hbfs-grid/adapter-devextreme-datasource-loader": minor
"@hbfs-grid/i18n-i18next": minor
"@hbfs-grid/multi-grid": minor
---

Initial public release: publish metadata, tier-framed READMEs, fixed-lockstep versioning, and tokenless npm Trusted Publishing.
```

> A `minor` bump on a `0.0.0` baseline produces `0.1.0`, the intended first public version. Because every shipped package is in the fixed group, listing them all keeps the changeset explicit; Changesets would bump the rest of the group regardless.

- [ ] **Step 5: Verify changeset status reads the changeset cleanly**

Run: `bun run changeset:status`

Expected: it reports all eleven packages bumping to `0.1.0` with no error.

- [ ] **Step 6: Commit**

Run: `bun run format:write` then commit.

Commit: `docs(release): add release docs section, INDEX update, and release changeset`

---

## Final Verification

Run:

```bash
bun run lint
bun run format
bun run typecheck
bun run test
bun run build
bun run release:gate
bun run changeset:status
```

Expected:

- `bun run lint`: PASS
- `bun run format`: PASS
- `bun run typecheck`: PASS
- `bun run test`: PASS (including every `scripts/release/*.test.ts`)
- `bun run build`: PASS
- `bun run release:gate`: PASS (build + metadata + peer-boundary + publint/attw + smoke-install + dist Playwright)
- `bun run changeset:status`: reports all eleven packages bumping to `0.1.0`

Do **not** run `bun run release` locally — publishing is CI-only over OIDC after the "Version Packages" PR merges.

## Phase 22 Self-Review Notes

- **Part A lands before Phase 21.** Tasks 1–4 (scope lock, fixed group, bootstrap runbook, publishable-set verification) are the Pre-21 foundation and carry an explicit checkpoint; Part B (Tasks 5–14) runs after Phase 21.
- **Tokenless by construction.** Task 10's test asserts no `NPM_TOKEN` and no `--provenance` in the workflow, plus `id-token: write` + `contents: write` and Node 24, exactly matching the design's floor (npm ≥ 11.5.1).
- **Publishable set is data-driven.** A single `listPublishablePackages()` (Task 3) feeds metadata, peer-boundary, publint, smoke, and the count assertion — gates can't drift from the workflow.
- **No feature code.** Release prep ships tooling, metadata, governance, and CI only; it consumes every earlier phase and re-implements nothing. No new core message keys are introduced (the DoD message-key item is N/A and recorded as such).
- **Renamed-away package.** Several tasks assert `packages/adapter-devextreme` is absent and that the publishable set uses `@hbfs-grid/adapter-devextreme-datasource-loader`, matching Phase 17.
- **Deferred respected.** `@hbfs-grid/adapter-devextreme-odata` is never published (no stub); any such package must be `private: true` and is excluded by the lister.
