import { existsSync, readdirSync } from "node:fs";
import { copyFile, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { transformAsync } from "@babel/core";
import { defineConfig } from "tsdown";

const rootDir = dirname(fileURLToPath(import.meta.url));
const fromRoot = (...segments: string[]): string => join(rootDir, ...segments);
const packageFilter = process.env.BGRID_TSDOWN_PACKAGE;

const packageNames = readdirSync(fromRoot("packages"), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .filter((name) => existsSync(fromRoot("packages", name, "src", "index.ts")))
  .filter((name) => packageFilter === undefined || name === packageFilter)
  .sort();

if (packageNames.length === 0) {
  throw new Error(`No packages matched${packageFilter ? ` "${packageFilter}"` : ""}.`);
}

const entriesFor = (name: string): string[] => {
  const entries = [fromRoot("packages", name, "src", "index.ts")];
  const testing = fromRoot("packages", name, "src", "testing", "index.ts");
  if (existsSync(testing)) entries.push(testing);
  return entries;
};

const compileReactDist = async (outDir: string): Promise<void> => {
  const files = (await readdir(outDir)).filter((file) => file.endsWith(".js"));
  if (files.length === 0) throw new Error(`React Compiler: no JS files found in ${outDir}.`);

  for (const file of files) {
    const path = join(outDir, file);
    const result = await transformAsync(await readFile(path, "utf8"), {
      filename: path,
      plugins: [["babel-plugin-react-compiler", {}]],
      sourceMaps: true,
    });
    if (!result?.code) throw new Error(`React Compiler produced no output for ${path}.`);
    await writeFile(path, result.code);
    if (result.map) await writeFile(`${path}.map`, JSON.stringify(result.map));
  }
};

const copyReactStyles = async (): Promise<void> => {
  const source = fromRoot("packages", "react", "src", "styles.css");
  if (!existsSync(source)) throw new Error("Missing packages/react/src/styles.css.");
  const outDir = fromRoot("packages", "react", "dist");
  await mkdir(outDir, { recursive: true });
  await copyFile(source, join(outDir, "styles.css"));
};

export default defineConfig(
  packageNames.map((name) => ({
    entry: entriesFor(name),
    outDir: fromRoot("packages", name, "dist"),
    format: "esm",
    platform: "neutral",
    deps: {
      neverBundle: [
        "@bgrid/core",
        "@bgrid/react",
        "@base-ui/react",
        "@base-ui/react/menu",
        "react",
        "react-dom",
        "react/compiler-runtime",
        "react/jsx-dev-runtime",
        "react/jsx-runtime",
        "vitest",
      ],
    },
    fixedExtension: false,
    dts: {
      build: true,
    },
    clean: true,
    sourcemap: true,
    onSuccess:
      name === "react"
        ? async () => {
            await compileReactDist(fromRoot("packages", "react", "dist"));
            await copyReactStyles();
          }
        : undefined,
  })),
);
