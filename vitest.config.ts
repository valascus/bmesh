import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@bgrid/core/testing": resolve("packages/core/src/testing/index.ts"),
      "@bgrid/core": resolve("packages/core/src/index.ts"),
      "@bgrid/react": resolve("packages/react/src/index.ts"),
      "@bgrid/base-ui": resolve("packages/base-ui/src/index.ts"),
    },
  },
  test: {
    coverage: {
      provider: "v8",
      reporter: ["text", "html"],
    },
    projects: [
      {
        test: {
          name: "node",
          environment: "node",
          include: ["packages/**/*.test.ts"],
          exclude: ["packages/react/**/*.test.ts"],
        },
      },
      {
        test: {
          name: "react",
          environment: "happy-dom",
          include: ["packages/react/**/*.test.ts", "packages/react/**/*.test.tsx"],
        },
      },
      {
        test: {
          name: "base-ui",
          environment: "happy-dom",
          include: ["packages/base-ui/**/*.test.ts", "packages/base-ui/**/*.test.tsx"],
        },
      },
    ],
  },
});
