import { fileURLToPath, URL } from "node:url";
import mdx from "@astrojs/mdx";
import react from "@astrojs/react";
import { defineConfig } from "astro/config";
import pagefind from "astro-pagefind";

const examplesSrc = fileURLToPath(new URL("../examples/src", import.meta.url));
const fromRoot = (path) => fileURLToPath(new URL(`../../${path}`, import.meta.url));

// Resolve every @hbfs-grid/* import to the package `src` entry, mirroring
// `apps/examples/vite.config.ts`. The docs islands import the SAME example components as the
// Playwright fixtures (via the shared manifest), so the docs site needs the identical resolution
// surface — including the side-effectful `@hbfs-grid/themes/*.css` files and the optional batteries
// (`@hbfs-grid/base-ui`, `@hbfs-grid/finance`, `@hbfs-grid/multi-grid`). Resolving to `src` means the docs build
// does not depend on a prior `bun run build` of the packages.
export default defineConfig({
  site: "https://server-solutions.github.io",
  base: "/hbfs-grid",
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
        { find: "@hbfs-grid/base-ui", replacement: fromRoot("packages/base-ui/src/index.ts") },
        { find: "@hbfs-grid/finance", replacement: fromRoot("packages/finance/src/index.ts") },
        {
          find: "@hbfs-grid/multi-grid",
          replacement: fromRoot("packages/multi-grid/src/index.ts"),
        },
        {
          find: "@hbfs-grid/react/styles.css",
          replacement: fromRoot("packages/react/src/styles.css"),
        },
        { find: "@hbfs-grid/react", replacement: fromRoot("packages/react/src/index.ts") },
        { find: "@hbfs-grid/core", replacement: fromRoot("packages/core/src/index.ts") },
        {
          find: /^@hbfs-grid\/themes\/(.*\.css)$/,
          replacement: fromRoot("packages/themes/src/$1"),
        },
      ],
    },
  },
});
