import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vite";
import babel from "@rolldown/plugin-babel";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";

const fromRoot = (path: string): string => fileURLToPath(new URL(`../../${path}`, import.meta.url));

export default defineConfig({
  plugins: [react(), babel({ presets: [reactCompilerPreset()] })],
  resolve: {
    alias: [
      { find: "@bmesh/adapter-kit", replacement: fromRoot("packages/adapter-kit/src/index.ts") },
      { find: "@bmesh/base-ui", replacement: fromRoot("packages/base-ui/src/index.ts") },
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
      { find: "@bmesh/multi-grid", replacement: fromRoot("packages/multi-grid/src/index.ts") },
      { find: "@bmesh/finance", replacement: fromRoot("packages/finance/src/index.ts") },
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
      { find: /^@bmesh\/themes\/(.*\.css)$/, replacement: fromRoot("packages/themes/src/$1") },
    ],
  },
  server: { port: 48317, host: "127.0.0.1" },
});
