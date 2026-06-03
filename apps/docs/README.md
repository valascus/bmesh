# hbfs-grid docs

The Astro documentation site for hbfs-grid. React islands share their example components with the
`apps/examples` Playwright fixtures (`apps/examples/src/examples/manifest.ts`), so a documented
example and its test render the identical UI.

## Commands

```sh
bun --cwd apps/docs run dev        # local dev server
bun --cwd apps/docs run build:api  # generate the CI-gated TypeDoc API appendix
bun --cwd apps/docs run build      # astro build + pagefind search index
bun --cwd apps/docs run preview    # preview the built site
```

## Search and highlighting

Search is powered by Pagefind (indexed during `build`). Code highlighting uses Astro's bundled
Shiki renderer (`shikiConfig` in `astro.config.mjs`).

## Deploy

Deployment runs from `.github/workflows/docs.yml` to GitHub Pages on pushes to `main`. It is
intentionally **separate** from the package release workflow and never publishes to npm.
