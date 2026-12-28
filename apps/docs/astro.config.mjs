import { fileURLToPath, URL } from "node:url";
import mdx from "@astrojs/mdx";
import react from "@astrojs/react";
import { defineConfig } from "astro/config";
import pagefind from "astro-pagefind";

const examplesSrc = fileURLToPath(new URL("../examples/src", import.meta.url));
const fromRoot = (path) => fileURLToPath(new URL(`../../${path}`, import.meta.url));

// Resolve every @bmesh/* import to the package `src` entry, mirroring
// `apps/examples/vite.config.ts`. The docs islands import the SAME example components as the
// Playwright fixtures (via the shared manifest), so the docs site needs the identical resolution
// surface — including the side-effectful `@bmesh/themes/*.css` files and the optional batteries
// (`@bmesh/base-ui`, `@bmesh/finance`, `@bmesh/multi-grid`). Resolving to `src` means the docs build
// does not depend on a prior `bun run build` of the packages.
export default defineConfig({
  site: "https://valascus.github.io",
  base: "/bmesh",
  integrations: [react(), mdx(), pagefind()],
  markdown: {
    // `github-dark-high-contrast` keeps code-fence comment tokens above the WCAG AA 4.5:1
    // contrast threshold (plain `github-dark` renders comments at #6a737d on #24292e ≈ 3.04:1,
    // which the docs axe budget rejects). The high-contrast variant is GitHub's AA-compliant theme.
    shikiConfig: { theme: "github-dark-high-contrast", wrap: true },
  },
  vite: {
    resolve: {
      alias: [
        { find: "@examples", replacement: examplesSrc },
        {
          find: "@bmesh/adapter-kit",
          replacement: fromRoot("packages/adapter-kit/src/index.ts"),
        },
        { find: "@bmesh/base-ui", replacement: fromRoot("packages/base-ui/src/index.ts") },
        { find: "@bmesh/finance", replacement: fromRoot("packages/finance/src/index.ts") },
        {
          find: "@bmesh/editing/styles.css",
          replacement: fromRoot("packages/editing/src/styles.css"),
        },
        {
          find: "@bmesh/editing/react-hook-form",
          replacement: fromRoot("packages/editing/src/react-hook-form/index.ts"),
        },
        {
          find: "@bmesh/editing/react",
          replacement: fromRoot("packages/editing/src/react/index.ts"),
        },
        { find: "@bmesh/editing", replacement: fromRoot("packages/editing/src/index.ts") },
        {
          find: "@bmesh/multi-grid",
          replacement: fromRoot("packages/multi-grid/src/index.ts"),
        },
        {
          find: "@bmesh/react/styles.css",
          replacement: fromRoot("packages/react/src/styles.css"),
        },
        { find: "@bmesh/react", replacement: fromRoot("packages/react/src/index.ts") },
        {
          find: "@bmesh/core/internal",
          replacement: fromRoot("packages/core/src/internal/index.ts"),
        },
        { find: "@bmesh/core", replacement: fromRoot("packages/core/src/index.ts") },
        {
          find: /^@bmesh\/themes\/(.*\.css)$/,
          replacement: fromRoot("packages/themes/src/$1"),
        },
      ],
    },
  },
});
