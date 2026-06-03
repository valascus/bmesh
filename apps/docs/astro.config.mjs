import { fileURLToPath, URL } from "node:url";
import mdx from "@astrojs/mdx";
import react from "@astrojs/react";
import { defineConfig } from "astro/config";
import pagefind from "astro-pagefind";

const examplesSrc = fileURLToPath(new URL("../examples/src", import.meta.url));
const fromRoot = (path) => fileURLToPath(new URL(`../../${path}`, import.meta.url));

// Resolve every @bgrid/* import to the package `src` entry, mirroring
// `apps/examples/vite.config.ts`. The docs islands import the SAME example components as the
// Playwright fixtures (via the shared manifest), so the docs site needs the identical resolution
// surface — including the side-effectful `@bgrid/themes/*.css` files and the optional batteries
// (`@bgrid/base-ui`, `@bgrid/finance`, `@bgrid/multi-grid`). Resolving to `src` means the docs build
// does not depend on a prior `bun run build` of the packages.
export default defineConfig({
  site: "https://server-solutions.github.io",
  base: "/bgrid",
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
        { find: "@bgrid/base-ui", replacement: fromRoot("packages/base-ui/src/index.ts") },
        { find: "@bgrid/finance", replacement: fromRoot("packages/finance/src/index.ts") },
        { find: "@bgrid/multi-grid", replacement: fromRoot("packages/multi-grid/src/index.ts") },
        { find: "@bgrid/react/styles.css", replacement: fromRoot("packages/react/src/styles.css") },
        { find: "@bgrid/react", replacement: fromRoot("packages/react/src/index.ts") },
        { find: "@bgrid/core", replacement: fromRoot("packages/core/src/index.ts") },
        { find: /^@bgrid\/themes\/(.*\.css)$/, replacement: fromRoot("packages/themes/src/$1") },
      ],
    },
  },
});
