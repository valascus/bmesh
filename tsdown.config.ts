import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { defineConfig } from "tsdown";

const packageNames = readdirSync("packages", { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .filter((name) => existsSync(join("packages", name, "src", "index.ts")))
  .sort();

const entriesFor = (name: string): string[] => {
  const entries = [join("packages", name, "src", "index.ts")];
  const testing = join("packages", name, "src", "testing", "index.ts");
  if (existsSync(testing)) entries.push(testing);
  return entries;
};

export default defineConfig(
  packageNames.map((name) => ({
    entry: entriesFor(name),
    outDir: join("packages", name, "dist"),
    format: "esm",
    platform: "neutral",
    deps: {
      neverBundle: ["vitest"],
    },
    fixedExtension: false,
    dts: {
      build: true,
    },
    clean: true,
    sourcemap: true,
  })),
);
