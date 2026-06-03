import { resolve } from "node:path";
import { defineConfig, type Plugin } from "vitest/config";

// The examples manifest is pure, but importing it transitively pulls in every example component
// module, which import CSS side effects (`@hbfs-grid/react/styles.css`, `@hbfs-grid/themes/*.css`). The
// node-environment `examples` project has no CSS pipeline, so stub `.css` imports to empty modules.
const stubCss = (): Plugin => ({
  name: "stub-css",
  enforce: "pre",
  resolveId(id) {
    return id.endsWith(".css") ? `\0stub-css:${id}` : null;
  },
  load(id) {
    return id.startsWith("\0stub-css:") ? "export default {};" : null;
  },
});

const workspaceAlias = {
  "@hbfs-grid/core/testing": resolve("packages/core/src/testing/index.ts"),
  "@hbfs-grid/core": resolve("packages/core/src/index.ts"),
  "@hbfs-grid/react": resolve("packages/react/src/index.ts"),
  "@hbfs-grid/base-ui": resolve("packages/base-ui/src/index.ts"),
  "@hbfs-grid/export-excel": resolve("packages/export-excel/src/index.ts"),
  // Leaf packages. Place "/testing" (and longer) keys before their shorter
  // prefix so the most specific subpath wins (Vite does not guarantee
  // longest-match), mirroring how "@hbfs-grid/core/testing" precedes "@hbfs-grid/core".
  "@hbfs-grid/adapter-kit/testing": resolve("packages/adapter-kit/src/testing/index.ts"),
  "@hbfs-grid/adapter-kit": resolve("packages/adapter-kit/src/index.ts"),
  "@hbfs-grid/adapter-rest": resolve("packages/adapter-rest/src/index.ts"),
  "@hbfs-grid/adapter-devextreme-datasource-loader": resolve(
    "packages/adapter-devextreme-datasource-loader/src/index.ts",
  ),
  "@hbfs-grid/finance": resolve("packages/finance/src/index.ts"),
  "@hbfs-grid/multi-grid": resolve("packages/multi-grid/src/index.ts"),
  "@hbfs-grid/i18n-i18next": resolve("packages/i18n-i18next/src/index.ts"),
};

export default defineConfig({
  resolve: {
    alias: workspaceAlias,
  },
  test: {
    coverage: {
      provider: "v8",
      reporter: ["text", "html"],
    },
    projects: [
      {
        resolve: { alias: workspaceAlias },
        test: {
          name: "node",
          environment: "node",
          include: ["packages/**/*.test.ts"],
          // The explicit `exclude` replaces Vitest's defaults, so re-add `**/node_modules/**`
          // to keep workspace symlinks (e.g. base-ui's @hbfs-grid/react) from leaking DOM `.test.ts`
          // files into the no-DOM node project.
          exclude: ["**/node_modules/**", "packages/react/**/*.test.ts"],
        },
      },
      {
        resolve: { alias: workspaceAlias },
        test: {
          name: "react",
          environment: "happy-dom",
          include: ["packages/react/**/*.test.ts", "packages/react/**/*.test.tsx"],
        },
      },
      {
        resolve: { alias: workspaceAlias },
        test: {
          name: "base-ui",
          environment: "happy-dom",
          include: ["packages/base-ui/**/*.test.ts", "packages/base-ui/**/*.test.tsx"],
        },
      },
      {
        plugins: [stubCss()],
        resolve: { alias: workspaceAlias },
        test: {
          name: "examples",
          environment: "node",
          // Pure helpers in the examples harness (e.g. the example manifest). The `.test.tsx`
          // exclude keeps DOM-bearing example tests, if any, out of this no-DOM node project.
          include: ["apps/examples/src/**/*.test.ts"],
          exclude: ["**/node_modules/**", "apps/examples/src/**/*.test.tsx"],
        },
      },
      {
        resolve: { alias: workspaceAlias },
        test: {
          name: "leaf-dom",
          environment: "happy-dom",
          // DOM-bearing leaf tests (.test.tsx). Pure-logic leaf .test.ts files
          // are covered by the node project.
          include: [
            "packages/{adapter-kit,adapter-rest,adapter-devextreme-datasource-loader,finance,multi-grid,i18n-i18next}/**/*.test.tsx",
          ],
        },
      },
      {
        resolve: { alias: workspaceAlias },
        test: {
          name: "scripts",
          environment: "node",
          include: ["scripts/**/*.test.ts"],
        },
      },
    ],
  },
});
