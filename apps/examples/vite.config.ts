import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const fromRoot = (path: string): string => fileURLToPath(new URL(`../../${path}`, import.meta.url));

export default defineConfig({
  plugins: [
    react({
      babel: { plugins: [["babel-plugin-react-compiler", {}]] },
    }),
  ],
  resolve: {
    alias: [
      { find: "@hbfs-grid/base-ui", replacement: fromRoot("packages/base-ui/src/index.ts") },
      { find: "@hbfs-grid/finance", replacement: fromRoot("packages/finance/src/index.ts") },
      {
        find: "@hbfs-grid/react/styles.css",
        replacement: fromRoot("packages/react/src/styles.css"),
      },
      { find: "@hbfs-grid/react", replacement: fromRoot("packages/react/src/index.ts") },
      { find: "@hbfs-grid/core", replacement: fromRoot("packages/core/src/index.ts") },
      { find: /^@hbfs-grid\/themes\/(.*\.css)$/, replacement: fromRoot("packages/themes/src/$1") },
    ],
  },
  server: { port: 48317, host: "127.0.0.1" },
});
