import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

const workspaceAlias = {
  "@bgrid/core/testing": resolve("packages/core/src/testing/index.ts"),
  "@bgrid/core": resolve("packages/core/src/index.ts"),
  "@bgrid/react": resolve("packages/react/src/index.ts"),
  "@bgrid/base-ui": resolve("packages/base-ui/src/index.ts"),
  "@bgrid/export-excel": resolve("packages/export-excel/src/index.ts"),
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
          // to keep workspace symlinks (e.g. base-ui's @bgrid/react) from leaking DOM `.test.ts`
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
    ],
  },
});
