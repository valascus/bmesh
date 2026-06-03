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
