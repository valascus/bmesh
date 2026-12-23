/**
 * Perf harness build (bmesh vs other-grid). `vite build --config vite.perf.config.ts` then
 * `vite preview --config vite.perf.config.ts`; the Playwright perf spec drives the built pages.
 *
 * - bmesh is compiled from source with babel-plugin-react-compiler, as the published dist is.
 * - React is the PRODUCTION build by default (timing runs, phase v2-02 §4). `PERF_REACT=profiling`
 *   builds the same pages with `react-dom/profiling` into `dist-perf/profiling/`, used only for
 *   <Profiler> commit counts (the profiling build's component tracks cost ~21% of mount; see
 *   docs/benchmarks/p2-step0-trace.md).
 * - other-grid's page is added only when OTHER_GRID_ROOT (default ~/other-grid) has installed deps; its
 *   source is aliased as `@othergrid/grid`, styled with its own Tailwind theme, and shares bmesh's React.
 */
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL, URL } from "node:url";
import { defineConfig, type Plugin, type PluginOption } from "vite";
import react from "@vitejs/plugin-react";

const fromRoot = (path: string): string => fileURLToPath(new URL(`../../${path}`, import.meta.url));
const here = (path: string): string => fileURLToPath(new URL(path, import.meta.url));
const otherGridRoot = (process.env.OTHER_GRID_ROOT ?? "~/other-grid").replaceAll("\\", "/");
const hasOtherGrid = existsSync(`${otherGridRoot}/packages/grid/node_modules`);
const profiling = process.env.PERF_REACT === "profiling";
/** `PERF_DIST`: pages that `vite preview` serves instead of dist-perf (perf/quiet/run.mjs). */
const dist = process.env.PERF_DIST ?? here("./dist-perf");

const otherGridCssPaths = (): Plugin => ({
  name: "perf-othergrid-css-root",
  enforce: "pre",
  transform(code, id) {
    if (!id.endsWith("perf/othergrid.css")) return null;
    return code.replaceAll("__OTHER_GRID_ROOT__", otherGridRoot);
  },
});

const otherGridPlugins = async (): Promise<PluginOption[]> => {
  if (!hasOtherGrid) return [];
  const require = createRequire(`${otherGridRoot}/package.json`);
  const tailwindEntry = require.resolve("@tailwindcss/vite");
  const tailwind = (await import(pathToFileURL(tailwindEntry).href)) as {
    default: () => PluginOption;
  };
  return [otherGridCssPaths(), tailwind.default()];
};

/**
 * `items-prototype.html?grids=one`: the reference page with the grid that it shows, without the two of its other
 * layouts, to compare it with the limit for one grid. The page itself has no such option.
 */
const oneGrid = (): Plugin => ({
  name: "perf-one-grid",
  enforce: "pre",
  transform(code, id) {
    if (!id.replaceAll("\\", "/").endsWith("/items-workbench/index.tsx")) return null;
    const isOne = 'new URLSearchParams(globalThis.location.search).get("grids") === "one"';
    let count = 0;
    const next = code.replace(
      /const (bankGrid|ledgerGrid) = useItemsGrid\(/g,
      (_, name: string) => {
        count += 1;
        return `const ${name} = ${isOne} ? standardGrid : useItemsGrid(`;
      },
    );
    if (count !== 2) throw new Error("perf-one-grid: the page makes its grids in another way now");
    return next;
  },
});

export default defineConfig(async () => ({
  root: here("./perf"),
  base: "./",
  plugins: [
    oneGrid(),
    react({
      babel: {
        plugins: [
          [
            "babel-plugin-react-compiler",
            {
              // What the published dist compiles, and the reference page as the examples app does.
              sources: (file: string) =>
                /\/(packages\/react\/src|examples\/items-workbench)\//.test(
                  file.replaceAll("\\", "/"),
                ),
            },
          ],
        ],
      },
    }),
    ...(await otherGridPlugins()),
  ],
  resolve: {
    dedupe: ["react", "react-dom"],
    alias: [
      {
        find: /^react-dom\/client$/,
        replacement: here(`./node_modules/react-dom/${profiling ? "profiling" : "client"}.js`),
      },
      { find: /^react$/, replacement: here("./node_modules/react/index.js") },
      { find: /^react\/jsx-runtime$/, replacement: here("./node_modules/react/jsx-runtime.js") },
      { find: /^react-dom$/, replacement: here("./node_modules/react-dom/index.js") },
      { find: "@bmesh/adapter-kit", replacement: fromRoot("packages/adapter-kit/src/index.ts") },
      { find: "@bmesh/base-ui", replacement: fromRoot("packages/base-ui/src/index.ts") },
      {
        find: "@bmesh/editing/styles.css",
        replacement: fromRoot("packages/editing/src/styles.css"),
      },
      {
        find: "@bmesh/editing/react",
        replacement: fromRoot("packages/editing/src/react/index.ts"),
      },
      { find: "@bmesh/editing", replacement: fromRoot("packages/editing/src/index.ts") },
      { find: "@bmesh/multi-grid", replacement: fromRoot("packages/multi-grid/src/index.ts") },
      { find: "@bmesh/finance", replacement: fromRoot("packages/finance/src/index.ts") },
      { find: "@bmesh/react/styles.css", replacement: fromRoot("packages/react/src/styles.css") },
      { find: "@bmesh/react", replacement: fromRoot("packages/react/src/index.ts") },
      { find: "@bmesh/core/testing", replacement: fromRoot("packages/core/src/testing/index.ts") },
      { find: "@bmesh/core", replacement: fromRoot("packages/core/src/index.ts") },
      { find: /^@bmesh\/themes\/(.*\.css)$/, replacement: fromRoot("packages/themes/src/$1") },
      { find: /^@othergrid\/grid\/(.*)$/, replacement: `${otherGridRoot}/packages/grid/src/$1` },
      { find: /^@othergrid\/theme\/(.*)$/, replacement: `${otherGridRoot}/packages/theme/$1` },
      { find: /^tailwindcss$/, replacement: `${otherGridRoot}/node_modules/tailwindcss/index.css` },
    ],
  },
  server: { fs: { allow: [fromRoot(""), otherGridRoot] } },
  preview: { port: Number(process.env.PERF_PORT ?? 48318), host: "127.0.0.1", strictPort: true },
  define: { __PERF_REACT__: JSON.stringify(profiling ? "profiling" : "production") },
  build: {
    outDir: profiling ? `${dist}/profiling` : dist,
    emptyOutDir: true,
    reportCompressedSize: false,
    rollupOptions: {
      input: {
        bmesh: here("./perf/bmesh.html"),
        editing: here("./perf/editing.html"),
        "finance-split": here("./perf/finance-split.html"),
        "items-prototype": here("./perf/items-prototype.html"),
        ...(hasOtherGrid && !profiling ? { othergrid: here("./perf/othergrid.html") } : {}),
      },
    },
  },
}));
