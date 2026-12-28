import { resolve } from "node:path";
import { defineConfig, type Plugin } from "vitest/config";

// The examples manifest is pure, but importing it transitively pulls in every example component
// module, which import CSS side effects (`@bmesh/react/styles.css`, `@bmesh/themes/*.css`). The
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
  "@bmesh/core/internal": resolve("packages/core/src/internal/index.ts"),
  "@bmesh/core/testing": resolve("packages/core/src/testing/index.ts"),
  "@bmesh/core": resolve("packages/core/src/index.ts"),
  "@bmesh/react": resolve("packages/react/src/index.ts"),
  "@bmesh/base-ui": resolve("packages/base-ui/src/index.ts"),
  "@bmesh/export-excel": resolve("packages/export-excel/src/index.ts"),
  // Leaf packages. Place "/testing" (and longer) keys before their shorter
  // prefix so the most specific subpath wins (Vite does not guarantee
  // longest-match), mirroring how "@bmesh/core/testing" precedes "@bmesh/core".
  "@bmesh/adapter-kit/testing": resolve("packages/adapter-kit/src/testing/index.ts"),
  "@bmesh/adapter-kit": resolve("packages/adapter-kit/src/index.ts"),
  "@bmesh/adapter-rest": resolve("packages/adapter-rest/src/index.ts"),
  "@bmesh/adapter-devextreme-datasource-loader": resolve(
    "packages/adapter-devextreme-datasource-loader/src/index.ts",
  ),
  "@bmesh/finance": resolve("packages/finance/src/index.ts"),
  "@bmesh/editing/react-hook-form": resolve("packages/editing/src/react-hook-form/index.ts"),
  "@bmesh/editing/react": resolve("packages/editing/src/react/index.ts"),
  "@bmesh/editing/testing": resolve("packages/editing/src/testing/index.ts"),
  "@bmesh/editing": resolve("packages/editing/src/index.ts"),
  "@bmesh/multi-grid": resolve("packages/multi-grid/src/index.ts"),
  "@bmesh/i18n-i18next": resolve("packages/i18n-i18next/src/index.ts"),
};

// The slowest tests take 1 to 2 s alone and passed the default 5 s when other builds kept the machine
// busy. A test that hangs still fails.
const testTimeout = 20_000;
const domSetup = resolve("scripts/vitest-dom-setup.ts");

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
          testTimeout,
          environment: "node",
          include: ["packages/**/*.test.ts"],
          // The explicit `exclude` replaces Vitest's defaults, so re-add `**/node_modules/**`
          // to keep workspace symlinks (e.g. base-ui's @bmesh/react) from leaking DOM `.test.ts`
          // files into the no-DOM node project.
          exclude: ["**/node_modules/**", "packages/react/**/*.test.ts"],
        },
      },
      {
        resolve: { alias: workspaceAlias },
        test: {
          name: "react",
          testTimeout,
          environment: "happy-dom",
          setupFiles: [domSetup],
          include: ["packages/react/**/*.test.ts", "packages/react/**/*.test.tsx"],
        },
      },
      {
        resolve: { alias: workspaceAlias },
        test: {
          name: "base-ui",
          testTimeout,
          environment: "happy-dom",
          setupFiles: [domSetup],
          include: ["packages/base-ui/**/*.test.ts", "packages/base-ui/**/*.test.tsx"],
        },
      },
      {
        plugins: [stubCss()],
        resolve: { alias: workspaceAlias },
        test: {
          name: "examples",
          testTimeout,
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
          testTimeout,
          environment: "happy-dom",
          setupFiles: [domSetup],
          // DOM-bearing leaf tests (.test.tsx). Pure-logic leaf .test.ts files
          // are covered by the node project.
          include: [
            "packages/{adapter-kit,adapter-rest,adapter-devextreme-datasource-loader,finance,editing,multi-grid,i18n-i18next}/**/*.test.tsx",
          ],
        },
      },
      {
        resolve: { alias: workspaceAlias },
        test: {
          name: "scripts",
          testTimeout,
          environment: "node",
          include: ["scripts/**/*.test.ts", "perf/**/*.test.ts", "apps/docs/tests/**/*.test.ts"],
        },
      },
    ],
  },
});
