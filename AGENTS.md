# Repository Guidelines

## Project Structure & Module Organization

This is a Bun workspace TypeScript monorepo for `bmesh`. Library packages live in `packages/*`; each package exposes `src/index.ts` plus its own `package.json` and `tsconfig.json`. Core contracts and the in-memory adapter are in `packages/core/src`. Apps live in `apps/*`: `apps/examples` is the Vite harness and Playwright target, while `apps/docs` is the Astro documentation site. Architecture notes and plans are in `CONTEXT.md`, `docs/adr`, and `docs/plans`.

## Build, Test, and Development Commands

- `bun install`: install workspace dependencies from `bun.lock`.
- `bun run lint`: run `oxlint` with warnings denied.
- `bun run format`: check formatting with `oxfmt`.
- `bun run format:write`: apply `oxfmt` formatting.
- `bun run typecheck`: type-check every package, the examples and their tests from source (`tsconfig.typecheck.json`); no build needed, and nothing is written.
- `bun run test`: run Vitest unit and contract tests.
- `bun run test:coverage`: generate V8 coverage reports.
- `bun run test:browser`: run Playwright tests against `apps/examples`.
- `bun run build`: build packages with `tsdown` and apps with their local build scripts.
- `bun run ci`: run lint, typecheck, unit tests, and build.

For local apps, run `bun --cwd apps/examples run dev` or `bun --cwd apps/docs run dev`.

## Coding Style & Naming Conventions

Write ESM TypeScript under strict settings from `tsconfig.base.json`, including `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`. Prefer explicit exported types for public APIs and keep entrypoints centralized through `src/index.ts`. Use kebab-case file names such as `evaluate-filter.ts`; colocate tests as `*.test.ts`. Formatting is owned by `oxfmt`.

## Testing Guidelines

Vitest matches `packages/**/*.test.ts`. React DOM tests can use the configured `happy-dom` environment under `packages/react/**/*.test.tsx`. Playwright tests live in `apps/examples/tests` and start the examples dev server automatically. Set `BMESH_BROWSER_PORT` to run them beside another checkout. Add focused tests for behavior changes, adapter contracts, filtering, grouping, selection, and export logic. Run at least `bun run test` and `bun run typecheck` before submitting changes.

## Commit & Pull Request Guidelines

History uses Conventional Commits, for example `feat(core): add adapter query contract` and `chore: bootstrap bmesh workspace`. Keep commits scoped by package or concern, such as `fix(core): handle empty group rows`. Pull requests should describe the change, note test coverage, link issues or plans, and include screenshots for visible UI changes. Add a Changeset with `bun run changeset` when package behavior or public APIs change.

## Agent-Specific Instructions

Respect existing ADRs and plans before changing architecture. Avoid generated output directories such as `dist`, `coverage`, `playwright-report`, and `test-results`. Keep changes narrowly scoped and do not revert unrelated work in the tree.
