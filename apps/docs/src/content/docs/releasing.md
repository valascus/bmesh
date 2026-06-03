---
title: Releasing & versioning
summary: How bgrid versions and publishes its packages — fixed lockstep, the release gate, and tokenless Trusted Publishing.
group: reference
order: 90
---

# Releasing & versioning

bgrid ships all `@bgrid/*` packages together at the same version (**fixed lockstep**, currently `0.x`). A single Changeset versions the whole set.

## How a release happens

1. Each feature PR carries a Changeset (`bun run changeset`).
2. Merging PRs accumulates changesets; the Changesets bot opens a **"Version Packages"** PR that bumps every package in lockstep and updates changelogs.
3. Merging that PR triggers the release workflow, which runs the **release gate** (build + `publint` + `@arethetypeswrong/cli` + a fresh-tarball install smoke + the dist Playwright suite) and then publishes to npm over **tokenless Trusted Publishing** (GitHub Actions OIDC — no npm token, provenance auto-generated).

## Package tiers

- **Required, neutral core:** `@bgrid/core`, `@bgrid/react` — never depend on a design-system/vendor package (enforced by a release gate).
- **Optional batteries:** UI defaults (`@bgrid/base-ui`, `@bgrid/themes`, `@bgrid/finance`), adapters (`@bgrid/adapter-kit`, `@bgrid/adapter-rest`, `@bgrid/adapter-devextreme-datasource-loader`), and integrations (`@bgrid/export-excel`, `@bgrid/i18n-i18next`, `@bgrid/multi-grid`).

See [`docs/RELEASING.md`](https://github.com/bgrid-io/bgrid/blob/main/docs/RELEASING.md) for the maintainer runbook.
