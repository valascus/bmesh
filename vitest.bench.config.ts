import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

// Core microbenchmarks (node). `bun run bench` writes JSON to perf/results/core-bench.json.
export default defineConfig({
  resolve: {
    alias: {
      "@bmesh/core/internal": resolve("packages/core/src/internal/index.ts"),
      "@bmesh/core/testing": resolve("packages/core/src/testing/index.ts"),
      "@bmesh/core": resolve("packages/core/src/index.ts"),
    },
  },
  test: {
    name: "bench",
    environment: "node",
    benchmark: {
      include: ["packages/*/bench/**/*.bench.ts"],
    },
  },
});
