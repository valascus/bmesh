import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { defineConfig } from "tsdown";

const packageNames = readdirSync("packages", { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .filter((name) => existsSync(join("packages", name, "src", "index.ts")))
  .sort();

export default defineConfig(
  packageNames.map((name) => ({
    entry: [join("packages", name, "src", "index.ts")],
    outDir: join("packages", name, "dist"),
    format: "esm",
    platform: "neutral",
    fixedExtension: false,
    dts: {
      build: true,
    },
    clean: true,
    sourcemap: true,
  })),
);
