# Releasing bmesh

## Canonical npm scope (locked Pre-21)

- **Canonical scope:** `@bmesh` (fallback `@bmesh-io` if `@bmesh` becomes unavailable).
- **Verification (2026-06-03):** `npm view @bmesh/core` returned `404 Not Found` (scope unclaimed and reservable by the bmesh org). Re-run `npm view @bmesh/core` before the first publish to reconfirm.
- This scope gates Phase 21's install/import doc copy and the Astro `site`/`base`, and Phase 22's publish workflow. Do **not** change it after 0.1.0 without a coordinated rename across every `package.json`, README, and doc.

## Versioning policy

- **Fixed lockstep at 0.x.** Every shipped `@bmesh/*` package bumps to the same version on every release (Changesets `fixed` group). At 0.x a breaking change is a minor bump; we reserve `1.0.0` for "the adapter contract is stable and all packages of the first version are published."

## Shipped vs private packages

- **Published at 0.1.0:** `@bmesh/core`, `@bmesh/react`, `@bmesh/themes`, `@bmesh/base-ui`, `@bmesh/finance`, `@bmesh/editing`, `@bmesh/export-excel`, `@bmesh/adapter-kit`, `@bmesh/adapter-rest`, `@bmesh/adapter-devextreme-datasource-loader`, `@bmesh/i18n-i18next`, `@bmesh/multi-grid` (12 packages).
- **Not published:** any package marked `private: true` (apps, and any future stub such as `@bmesh/adapter-devextreme-odata`, which is **deferred to a later version with no published stub**).

## Version ranges of the packages

`bun run smoke-install` installs the tarballs with the newest version of each peer that its range allows, and with `--oldest` with the lowest. Both import every entry and check its types, and then do so for `@bmesh/editing` and `/react` without react-hook-form.

| Range | Where | Why |
| --- | --- | --- |
| `@bmesh/*`: `^<version>`, as a dependency and as a peer | all but core and themes | All packages are released together and use each other's new functions, so one of another minor does not fit. `^` and not the exact version, so that an app has one copy of core. In the repo a dependency says `workspace:^`, and a peer says `*`: Changesets would make the release `1.0.0` when a peer leaves its range. |
| `react`, `react-dom`: `^19.0.0` | react, base-ui, finance, editing | The compiled code needs `react/compiler-runtime`, which React has since 19. The unit tests run on 19.3.1, and ran on 19.2.6; on 19.0.0 they passed on 2026-12-23, but for the one that uses `<Activity>`, which came with 19.2. |
| `@base-ui/react`: `^1.4.1` | base-ui | The tests run on 1.10.0, and ran on 1.4.1. |
| `exceljs`: `^4.4.0` | export-excel | The tests run on 4.4.0, which is also the newest that npm finds for the range. |
| `i18next`: `^26.3.0 \|\| ^27.0.0` | i18n-i18next | The tests run on 27.2.16, and ran on 26.7.2. Only its types are used. |
| `react-hook-form`: `^7.90.0`, optional | editing | For `@bmesh/editing/react-hook-form` only, which uses its types and the form of the app. The tests run on 7.94.0; on 2026-12-24 they passed on 7.90.0. Before it, an error that the app sets while the form is being sent, as with the answer of a server, does not reach the lines. npm refuses to install `@bmesh/editing` in an app with an older react-hook-form, as 7.54, even if the app never uses this entry; the answer is to update react-hook-form. |
| `vitest`: `^4.1.6 \|\| ^5.0.0`, optional | core | For `@bmesh/core/testing` only. The tests run on 5.1.2, and ran on 4.1.12. |
| `hono`: `^4.0.0 \|\| ^5.0.0`, optional | core, adapter-kit | For the test server of the `/testing` entries only. The tests run on 5.0.5, and ran on 4.13.28. |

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
   bun run release:publish --dry-run   # packs everything and lists what would go out
   bun run release:publish
   ```
   Do not use `npm publish` in a package folder or `changeset publish`: both leave `workspace:` ranges in the manifest, and npm cannot install such a package. `release:publish` publishes the tarballs of `scripts/release/pack-packages.ts`, in which each range between the packages is `^<version>`.
4. In the npm web UI (or `npm trust github` if on npm ≥ 11.10.0), configure a **per-package trusted publisher** for each shipped package pointing at this repo's `.github/workflows/release.yml` (GitHub Actions OIDC). After this, CI publishes tokenlessly — no `NPM_TOKEN`.

## Ongoing releases (CI, tokenless)

1. Land feature PRs, each carrying a Changeset (`bun run changeset`).
2. Changesets opens/updates a "Version Packages" release PR. Merging it bumps all packages in lockstep and updates changelogs.
3. The merge triggers `.github/workflows/release.yml`. It first runs the whole of `ci.yml` for that commit; only when that is green does the release job run the release gate and then `bun run release:publish` over OIDC (no token, no `--provenance` flag — provenance auto-generates for eligible public packages).
