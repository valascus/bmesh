# Phase 0 — Bootstrap

## Goal

Create the repository skeleton for `hbfs-grid`: a strict TypeScript monorepo that can be installed, linted, tested with Vitest, built, checked in CI, and released with Changesets before any grid runtime code exists.

This phase deliberately ships no grid behavior. Its output is the stable engineering foundation for every later phase.

## Architecture

- Respect ADR-0001: keep `@hbfs-grid/core` framework-agnostic and keep framework shells in separate packages.
- Respect ADR-0005: create a separate `@hbfs-grid/themes` package; do not put visual theme CSS in `@hbfs-grid/react`.
- Keep Bun as the package manager and workspace runner.
- Use Vitest as the unit test runner. Bun's test runner is not used because Vitest has stronger ecosystem maturity, coverage support, watch ergonomics, and React/browser-adjacent integration.
- Use Playwright for browser and integration tests. It is wired now but expected to become meaningful in Phase 3.
- Use `tsdown` for package builds, `oxlint` for linting, `oxfmt` for formatting, and Changesets for versioning.
- Use strict package boundaries from day one. Every package must build from `src/index.ts` and export only intentional public API.

## Tech Stack

- Runtime/package manager: Bun workspaces.
- Language: TypeScript with `strict`, `noUncheckedIndexedAccess`, and `exactOptionalPropertyTypes`.
- Unit tests: Vitest.
- Unit test DOM environment: happy-dom where needed; Node environment by default.
- Browser tests: Playwright.
- Build: tsdown.
- Lint/format: oxlint and oxfmt.
- Release: Changesets.
- CI: GitHub Actions.
- License: MIT.

## Required Sub-Skill

If the superpowers workflow is available, use `executing-plans` to implement this file. If it is not available, execute the steps directly and preserve the same TDD and commit discipline.

## Required Reading

- `CONTEXT.md`
- `docs/adr/0001-headless-core-with-framework-shells.md`
- `docs/adr/0005-structural-css-with-separate-themes-package.md`
- `docs/adr/0007-v1-finance-readiness-and-deferred-features.md`
- `docs/plans/INDEX.md`

## Packages And Apps

Create these package skeletons:

- `packages/core` -> `@hbfs-grid/core`
- `packages/react` -> `@hbfs-grid/react`
- `packages/themes` -> `@hbfs-grid/themes`
- `packages/multi-grid` -> `@hbfs-grid/multi-grid`
- `packages/finance` -> `@hbfs-grid/finance`
- `packages/export-excel` -> `@hbfs-grid/export-excel`
- `packages/adapter-rest` -> `@hbfs-grid/adapter-rest`
- `packages/adapter-devextreme` -> `@hbfs-grid/adapter-devextreme`
- `packages/i18n-i18next` -> `@hbfs-grid/i18n-i18next`

Decision update after Phase 4-5 planning: create `@hbfs-grid/base-ui` in Phase 5, not Phase 0. `@hbfs-grid/react` remains the structural shell; BaseUI-backed defaults live in the optional `@hbfs-grid/base-ui` package.

Create these app skeletons:

- `apps/examples`
- `apps/docs`

Decision update: v1 has 10 named packages once Phase 5 adds `@hbfs-grid/base-ui`. Phase 0 still bootstraps the original 9 package skeletons only.

## Repository Shape

```text
.
├── apps/
│   ├── docs/
│   └── examples/
├── docs/
│   ├── adr/
│   └── plans/
├── packages/
│   ├── adapter-devextreme/
│   ├── adapter-rest/
│   ├── core/
│   ├── export-excel/
│   ├── i18n-i18next/
│   ├── multi-grid/
│   ├── react/
│   ├── finance/
│   └── themes/
├── .changeset/
├── .github/workflows/ci.yml
├── LICENSE
├── README.md
├── package.json
├── playwright.config.ts
├── tsconfig.base.json
├── tsdown.config.ts
└── vitest.config.ts
```

## Standards

- Every package uses ESM.
- Every package declares `sideEffects: false`, except packages that ship CSS. `@hbfs-grid/themes` must declare CSS side effects.
- Every package has `src/index.ts`, `package.json`, `tsconfig.json`, and a minimal `README.md`.
- Every package build emits declarations.
- `apps/docs` is an Astro app. Source documentation should remain as Markdown/MDX files so developer-facing docs can be read directly in the repository and rendered into the public site.
- Root scripts are stable and phase-neutral:
  - `bun run lint`
  - `bun run format`
  - `bun run typecheck`
  - `bun run test`
  - `bun run test:watch`
  - `bun run test:coverage`
  - `bun run test:browser`
  - `bun run build`
  - `bun run ci`
  - `bun run changeset`
- Unit tests use Vitest syntax (`describe`, `it`, `expect`, `vi`) and never rely on Bun test globals.
- CI runs `bun install --frozen-lockfile`, lint, typecheck, unit tests, build, and Playwright install/check.
- Avoid framework dependencies in Phase 0 package code. Add React peer dependency declarations where package metadata needs them, but do not implement components yet. BaseUI metadata belongs to `@hbfs-grid/base-ui` when that package is added in Phase 5.

## Implementation Plan

### 1. Create Root Workspace Metadata

1. Add `package.json` at the repository root with:
   - `private: true`
   - `type: "module"`
   - workspaces for `packages/*` and `apps/*`
   - scripts listed in Standards
   - dev dependencies for TypeScript, Vitest, happy-dom, Playwright, tsdown, oxlint, oxfmt, and Changesets
2. Add `bunfig.toml` only if needed for stable workspace behavior. Prefer no extra config if Bun works from `package.json`.
3. Run `bun install`.
4. Commit:

```sh
git add package.json bun.lock
git commit -m "chore: initialize workspace"
```

### 2. Add Shared TypeScript Configuration

1. Add `tsconfig.base.json` with strict settings:
   - `strict: true`
   - `noUncheckedIndexedAccess: true`
   - `exactOptionalPropertyTypes: true`
   - `moduleResolution: "Bundler"`
   - `module: "ESNext"`
   - `target: "ES2022"`
   - `jsx: "react-jsx"`
   - `declaration: true`
2. Add a root `tsconfig.json` using project references for package and app configs.
3. Run `bun run typecheck`.
4. Commit:

```sh
git add tsconfig.base.json tsconfig.json
git commit -m "chore: add strict typescript config"
```

### 3. Add Package Skeletons

1. Create each package directory listed in Packages And Apps.
2. For each package, add:
   - `package.json`
   - `src/index.ts`
   - `tsconfig.json`
   - `README.md`
3. Use package export maps:

```json
{
  "exports": {
    ".": {
      "types": "./dist/index.d.ts",
      "import": "./dist/index.js"
    }
  }
}
```

4. In `@hbfs-grid/react`, declare `react` and `react-dom` as peer dependencies, but do not write React components yet.
5. In `@hbfs-grid/export-excel`, declare `exceljs` as a peer dependency.
6. In `@hbfs-grid/themes`, include an empty `src/index.ts` and prepare package metadata for future CSS exports.
7. Run `bun run typecheck`.
8. Commit:

```sh
git add packages
git commit -m "chore: add package skeletons"
```

### 4. Add App Skeletons

1. Create `apps/examples` with a minimal Vite-ready package skeleton, but no dependency on unpublished grid behavior.
2. Create `apps/docs` as an Astro-ready package skeleton with a `src/content` or equivalent Markdown/MDX content location. The polished docs site still belongs to Phase 21, but the framework choice is settled now.
3. Keep both apps buildable or no-op buildable.
4. Run `bun run typecheck`.
5. Commit:

```sh
git add apps
git commit -m "chore: add app skeletons"
```

### 5. Add Build Tooling

1. Add `tsdown.config.ts` that discovers package entrypoints and emits ESM plus declarations.
2. Ensure empty packages build without synthetic runtime code beyond `src/index.ts`.
3. Add package-level build scripts only if needed; prefer root orchestration.
4. Run `bun run build`.
5. Commit:

```sh
git add tsdown.config.ts package.json packages apps
git commit -m "chore: add package build pipeline"
```

### 6. Add Vitest

1. Add `vitest.config.ts`.
2. Default environment should be `node`.
3. Configure happy-dom only by file pattern or project override for future React tests, not globally for core tests.
4. Add one smoke test in `packages/core/src/smoke.test.ts`:

```ts
import { describe, expect, it } from "vitest";

describe("@hbfs-grid/core", () => {
  it("has a working Vitest setup", () => {
    expect(true).toBe(true);
  });
});
```

5. Run `bun run test`.
6. Keep the smoke test as a permanent CI sentinel because it proves Vitest is wired before real unit tests exist.
7. Commit:

```sh
git add vitest.config.ts packages/core/src/smoke.test.ts package.json
git commit -m "test: add vitest setup"
```

### 7. Add Lint And Format

1. Add oxlint config.
2. Add oxfmt config.
3. Configure ignore patterns for `dist`, coverage, Playwright reports, and lockfiles as appropriate.
4. Run:

```sh
bun run lint
bun run format
```

5. Commit:

```sh
git add .
git commit -m "chore: add lint and format tooling"
```

### 8. Add Playwright Skeleton

1. Add `playwright.config.ts`.
2. Add an empty or smoke browser test under `apps/examples/tests`.
3. Ensure `bun run test:browser` can run in CI after browsers are installed.
4. Keep browser assertions minimal. Phase 0 only proves the harness.
5. Commit:

```sh
git add playwright.config.ts apps/examples
git commit -m "test: add playwright skeleton"
```

### 9. Add CI

1. Add `.github/workflows/ci.yml`.
2. Run on pull requests and pushes to `main`.
3. Use Bun setup, install with frozen lockfile, then run:
   - `bun run lint`
   - `bun run typecheck`
   - `bun run test`
   - `bun run build`
4. Configure Playwright now, but do not require `test:browser` in CI until Phase 3 because there is no browser-visible grid yet.
5. Commit:

```sh
git add .github/workflows/ci.yml
git commit -m "ci: add validation workflow"
```

### 10. Add Release Metadata

1. Initialize Changesets.
2. Add `.changeset/config.json`.
3. Add root `LICENSE` with MIT text.
4. Add root `README.md` with:
   - package map
   - current project status
   - local development commands
   - architecture links to `CONTEXT.md` and ADRs
5. Run `bun run changeset` and verify it prompts.
6. Commit:

```sh
git add .changeset LICENSE README.md package.json
git commit -m "chore: add release metadata"
```

### 11. Final Verification

Run:

```sh
bun install --frozen-lockfile
bun run lint
bun run typecheck
bun run test
bun run build
bun run ci
```

If `bun run ci` is just a script wrapper around the individual commands, it must pass locally before Phase 0 is complete.

## Exit Criteria

- `bun install --frozen-lockfile` succeeds.
- `bun run lint` passes.
- `bun run format` can run without unwanted churn.
- `bun run typecheck` passes.
- `bun run test` runs Vitest and passes.
- `bun run build` exits successfully.
- CI workflow is committed and mirrors local validation.
- `bun run changeset` prompts successfully.
- `apps/docs` is Astro-ready, with docs authored as Markdown/MDX files.
- Root README explains the package map and commands.
- No grid behavior has been implemented yet.

## Risks And Mitigations

- **Package count drift:** v1 now has 10 named packages after the Phase 4-5 planning decision to add `@hbfs-grid/base-ui` in Phase 5. Do not add other packages unless a future ADR creates them explicitly.
- **Vitest DOM environment drift:** Use Node by default and happy-dom only where needed. Core must not accidentally depend on DOM APIs.
- **Theme package side effects:** Mark CSS side effects explicitly once CSS files exist, so bundlers do not drop theme imports.
- **CI cost too early:** Keep Playwright configured, but do not require browser tests until Phase 3 creates a browser surface.
- **Build config overreach:** Do not write custom build orchestration if `tsdown` can cover the package entrypoints directly.
