import { existsSync, readdirSync } from "node:fs";
import { copyFile, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { transformAsync } from "@babel/core";
import { defineConfig } from "tsdown";

const rootDir = dirname(fileURLToPath(import.meta.url));
const fromRoot = (...segments: string[]): string => join(rootDir, ...segments);
const packageFilter = process.env.BMESH_TSDOWN_PACKAGE;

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
  for (const subpath of ["internal", "testing", "react", "react-hook-form"]) {
    const entry = fromRoot("packages", name, "src", subpath, "index.ts");
    if (existsSync(entry)) entries.push(entry);
  }
  return entries;
};

/**
 * The built entry of each package that has client components: it starts with "use client", so that a
 * server component can import it. Core has none.
 */
const CLIENT_ENTRIES: Readonly<Record<string, string>> = {
  "base-ui": "index.js",
  editing: "react/index.js",
  finance: "index.js",
  react: "index.js",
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

const copyPackageStyles = async (name: string): Promise<void> => {
  const sourceDir = fromRoot("packages", name, "src");
  const outDir = fromRoot("packages", name, "dist");
  const files = (await readdir(sourceDir)).filter((file) => file.endsWith(".css"));
  await mkdir(outDir, { recursive: true });
  for (const file of files) {
    await copyFile(join(sourceDir, file), join(outDir, file));
  }
};

const afterBuild = (name: string): (() => Promise<void>) | undefined => {
  if (name === "react") {
    return async () => {
      await compileReactDist(fromRoot("packages", "react", "dist"));
      await copyPackageStyles("react");
    };
  }
  if (name === "themes" || name === "editing") {
    return async () => {
      await copyPackageStyles(name);
    };
  }
  return undefined;
};

export default defineConfig(
  packageNames.map((name) => ({
    entry: entriesFor(name),
    outDir: fromRoot("packages", name, "dist"),
    format: "esm",
    platform: "neutral",
    deps: {
      neverBundle: [
        // The packages of this repo, with their subpaths: when the build starts, the one that is
        // imported may not be built yet, and the bundler would warn that it cannot find it.
        /^@bmesh\//,
        // Externalize the whole BaseUI scope (every `@base-ui/react/*` subpath
        // plus its internals such as `@base-ui/utils`) so its transitive
        // CJS-only dep `use-sync-external-store` is never bundled into our ESM
        // dist — bundling it emits a `require("react")` that throws under pure
        // ESM consumers. BaseUI is a peer dependency, so it stays external.
        /^@base-ui\//,
        "use-sync-external-store",
        /^use-sync-external-store\//,
        // ExcelJS is a peer dependency of @bmesh/export-excel; bundling it
        // inlines its CJS `require("crypto")`/Node built-ins, which throw under
        // pure ESM. Keep it external so the consumer's own copy resolves.
        "exceljs",
        // i18next is a peer dependency of @bmesh/i18n-i18next (type-only today,
        // externalized defensively so a future runtime import is never bundled).
        "i18next",
        "react",
        // Optional peer of @bmesh/editing, for its types only.
        "react-hook-form",
        "react-dom",
        "react/compiler-runtime",
        "react/jsx-dev-runtime",
        "react/jsx-runtime",
        "vitest",
      ],
    },
    fixedExtension: false,
    dts: {
      generator: "tsrs",
    },
    clean: true,
    sourcemap: true,
    outputOptions: {
      banner: ({ fileName }: { fileName: string }) =>
        fileName === CLIENT_ENTRIES[name] ? '"use client";' : "",
    },
    onSuccess: afterBuild(name),
  })),
);
