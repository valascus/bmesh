# Releasing hbfs-grid

## Canonical npm scope (locked Pre-21)

- **Canonical scope:** `@hbfs-grid` (fallback `@hbfs-grid-io` if `@hbfs-grid` becomes unavailable).
- **Verification (2026-06-03):** `npm view @hbfs-grid/core` returned `404 Not Found` (scope unclaimed and reservable by the hbfs-grid org). Re-run `npm view @hbfs-grid/core` before the first publish to reconfirm.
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
