import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { type PackageManifest, packPackages, readManifest } from "./pack-packages.ts";
import ts from "@typescript/typescript6";
import { listPublishablePackages } from "./list-publishable-packages.ts";
import { runOrThrow } from "./run-command.ts";

/**
 * Installs the tarballs of all public packages with npm in an empty project outside the repo, as an app
 * does, and then uses every entry of every `exports`: JavaScript is imported in Node, types are checked
 * by TypeScript in both ways to resolve them, and style sheets are read.
 *
 * The packages of one app share one instance of what they keep by grid or tell by class: no module of theirs is in
 * two built files, and what one entry attaches to a grid the others find.
 *
 * Then react-hook-form is uninstalled, and the entries of `@bmesh/editing` that do not need it are used again.
 *
 * There are no `overrides` here on purpose: a range that npm cannot follow has to fail.
 *
 *   --oldest           the lowest version of each peer that the ranges allow, instead of the newest
 *   --tarballs <dir>   the tarballs of this folder, instead of packing the workspace
 *   --keep             leaves the project there; after a failure it always stays
 */

/** Style sheets only: its module is empty on purpose. */
const WITHOUT_EXPORTS = "@bmesh/themes";

export interface Entries {
  readonly modules: readonly string[];
  readonly styles: readonly string[];
}

export const entriesOf = (manifests: readonly PackageManifest[]): Entries => {
  const all = manifests.flatMap(({ name, exports = {} }) =>
    Object.keys(exports).map((key) => name + key.slice(1)),
  );
  return {
    modules: all.filter((entry) => !entry.endsWith(".css")),
    styles: all.filter((entry) => entry.endsWith(".css")),
  };
};

/** The peers from outside the project, with the range that the packages ask for. */
export const vendorPeers = (
  manifests: readonly PackageManifest[],
  oldest: boolean,
): Readonly<Record<string, string>> => {
  const peers: Record<string, string> = {};
  for (const { name, peerDependencies = {} } of manifests) {
    for (const [peer, range] of Object.entries(peerDependencies)) {
      if (peer.startsWith("@bmesh/")) continue;
      if (peers[peer] !== undefined && peers[peer] !== range) {
        throw new Error(`${name} asks for ${peer} ${range}, another package for ${peers[peer]}`);
      }
      peers[peer] = range;
    }
  }
  if (!oldest) return peers;
  return Object.fromEntries(
    Object.entries(peers).map(([peer, range]) => {
      // The majors are in order: "^4.0.0 || ^5.0.0".
      const lowest = /^\^(\d+\.\d+\.\d+)( \|\| \^\d+\.\d+\.\d+)*$/.exec(range)?.[1];
      if (lowest === undefined) throw new Error(`no lowest version of ${peer} ${range}`);
      return [peer, lowest];
    }),
  );
};

/** An optional peer of one entry. The other entries of that package have to work without it. */
export const OPTIONAL_PEER = {
  name: "react-hook-form",
  entry: "@bmesh/editing/react-hook-form",
  others: ["@bmesh/editing", "@bmesh/editing/react", "@bmesh/editing/testing"],
} as const;

/** The entries of client components: their first line says so to a server that renders them. */
export const CLIENT_ENTRIES: readonly string[] = [
  "@bmesh/base-ui",
  "@bmesh/editing/react",
  "@bmesh/finance",
  "@bmesh/react",
];

export const runtimeCheck = ({ modules, styles }: Entries): string => `
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
for (const entry of ${JSON.stringify(modules)}) {
  const code = readFileSync(fileURLToPath(import.meta.resolve(entry)), "utf8");
  if (code.startsWith('"use client";') !== ${JSON.stringify(CLIENT_ENTRIES)}.includes(entry)) {
    throw new Error(entry + ': "use client" is wrong at the top of the built file');
  }
  const names = Object.keys(await import(entry));
  if (names.length === 0 && entry !== "${WITHOUT_EXPORTS}") throw new Error(entry + " exports nothing");
  console.log(entry + ": " + names.length + " exports");
}
for (const entry of ${JSON.stringify(styles)}) {
  const css = readFileSync(fileURLToPath(import.meta.resolve(entry)), "utf8");
  if (!css.includes("{")) throw new Error(entry + " has no rules");
  console.log(entry + ": " + css.length + " characters");
}
`;

/**
 * Source modules that are in more than one built file of a package, by their source maps. A class or a `WeakMap` of
 * such a module would exist twice, and one entry would not know the grids of the other.
 */
export const doubledModules = (dist: string): readonly string[] => {
  const files = new Map<string, number>();
  for (const map of readdirSync(dist, { recursive: true, encoding: "utf8" })) {
    if (!map.endsWith(".js.map")) continue;
    const { sources } = JSON.parse(readFileSync(join(dist, map), "utf8")) as { sources: string[] };
    for (const source of new Set(sources.map((path) => resolve(dist, dirname(map), path)))) {
      files.set(source, (files.get(source) ?? 0) + 1);
    }
  }
  return [...files].flatMap(([source, count]) => (count > 1 ? [source] : [])).sort();
};

/** Run in the project: the root of core, its internal entry, react and editing know the same grid. */
export const SHARED_CHECK = `
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import * as core from "@bmesh/core";
import * as internal from "@bmesh/core/internal";
import { createEditChannel, createEditSession } from "@bmesh/editing";
import { useGridApi, useGridLayout, useLocalRows } from "@bmesh/react";
const same = (what, isSame) => {
  if (!isSame) throw new Error(what + " exists twice");
};
const columns = [{ id: "name", field: "name", type: "string" }];
const getRowId = (row) => row.id;
const rows = [{ id: "1", name: "a" }];
let api, adapter, width;
const App = () => {
  adapter = useLocalRows({ rows, columns, getRowId });
  api = useGridApi({ adapter, getRowId });
  const seen = {};
  core.geometryOf(api).attach({
    measure: () => ({
      header: seen, footer: undefined, topBand: undefined, scrollbar: { vertical: 0, horizontal: 0 },
      body: { x: 0, y: 0, width: 321, height: 0 },
    }),
    rowElement: () => null, cellElement: () => null, setScrollLeft: () => {}, scrollLeft: () => 0,
  });
  width = useGridLayout(api, (layout) => layout.body.width);
  return createElement("i");
};
renderToString(createElement(App));
same("InMemoryAdapter, of the root and in react,", adapter instanceof core.InMemoryAdapter);
same("the geometry of a grid, of the root and in react,", width === 321);
same("a grid of react, in the internal entry,", typeof api._displayRows === "function");
const channel = createEditChannel();
const grid = core.createGrid({ adapter: channel.connect(new core.InMemoryAdapter({ rows, columns, getRowId })), getRowId, enabled: false });
same("the edit seams before editing", internal.attachedEditSeamsOf(grid) === undefined);
createEditSession({ api: grid, mode: "cell", channel, onCellEdit: async () => {} });
const seams = internal.attachedEditSeamsOf(grid);
same("the edit seams, of editing and in the internal entry,", seams !== undefined);
same("the edit seams, of the root and in the internal entry,", seams === core.editSeamsOf(grid));
console.log("one instance of core for its entries, react and editing");
`;

// `any` would pass each check, so an entry whose types are lost has to fail.
const typeCheck = ({ modules }: Entries): string =>
  [
    "type IsAny<T> = 0 extends 1 & T ? true : false;",
    ...modules.map((entry, i) => `import * as entry${i} from ${JSON.stringify(entry)};`),
    ...modules.map((_, i) => `export const typed${i}: IsAny<typeof entry${i}> = false;`),
  ].join("\n");

const packageOf = (specifier: string): string =>
  specifier.split("/", specifier.startsWith("@") ? 2 : 1).join("/");

/**
 * Packages that the built files import and the manifest does not name. In the test project another package
 * brings them, so the import alone would not show it.
 */
export const undeclaredImports = (
  manifest: PackageManifest,
  files: readonly string[],
): readonly string[] => {
  const declared = new Set([
    manifest.name,
    ...Object.keys(manifest.dependencies ?? {}),
    ...Object.keys(manifest.peerDependencies ?? {}),
  ]);
  const used = files
    .flatMap((text) => ts.preProcessFile(text).importedFiles.map(({ fileName }) => fileName))
    .filter((specifier) => !specifier.startsWith("."))
    .map(packageOf);
  return [...new Set(used)].filter((name) => !declared.has(name)).sort();
};

const builtFiles = (dir: string): readonly string[] =>
  readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.(js|d\.ts)$/.test(file))
    .map((file) => readFileSync(join(dir, file), "utf8"));

const tarballsIn = (dir: string): readonly string[] =>
  readdirSync(dir)
    .filter((file) => file.endsWith(".tgz"))
    .map((file) => join(dir, file));

const main = async (): Promise<void> => {
  const oldest = process.argv.includes("--oldest");
  const given = process.argv.indexOf("--tarballs");
  const manifests = listPublishablePackages().map((pkg) => readManifest(pkg.dir));
  const workdir = mkdtempSync(join(tmpdir(), "bmesh-smoke-"));
  process.stdout.write(`smoke dir: ${workdir}\n`);

  const tarballDir = join(workdir, "tarballs");
  if (given === -1) {
    await packPackages(tarballDir);
  } else {
    const source = process.argv[given + 1];
    if (source === undefined) throw new Error("--tarballs needs a folder");
    mkdirSync(tarballDir);
    for (const file of tarballsIn(resolve(source)))
      copyFileSync(file, join(tarballDir, basename(file)));
  }

  const dependencies: Record<string, string> = { ...vendorPeers(manifests, oldest) };
  for (const { name, version } of manifests) {
    dependencies[name] = `file:tarballs/${name.slice(1).replace("/", "-")}-${version}.tgz`;
  }
  const writeProjectFile = (file: string, text: string): void =>
    writeFileSync(join(workdir, file), text);
  writeProjectFile(
    "package.json",
    JSON.stringify(
      {
        name: "smoke-consumer",
        private: true,
        type: "module",
        dependencies,
        devDependencies: {
          "@types/node": "^26.0.0",
          "@types/react": "^19.0.0",
          "@types/react-dom": "^19.0.0",
        },
      },
      null,
      2,
    ),
  );
  // `--no-audit`: an audit sends the names of all packages to the registry.
  await runOrThrow("npm", ["install", "--no-audit", "--no-fund", "--ignore-scripts"], workdir);

  for (const { name } of manifests) {
    const dir = join(workdir, "node_modules", name);
    const missing = undeclaredImports(readManifest(dir), builtFiles(join(dir, "dist")));
    if (missing.length > 0)
      throw new Error(`${name} imports without naming: ${missing.join(", ")}`);
    const doubled = doubledModules(join(dir, "dist"));
    if (doubled.length > 0) throw new Error(`${name} has twice: ${doubled.join(", ")}`);
  }

  const entries = entriesOf(manifests);
  writeProjectFile("smoke.mjs", runtimeCheck(entries));
  writeProjectFile("smoke.ts", typeCheck(entries));
  writeProjectFile("shared.mjs", SHARED_CHECK);
  const tsc = join(
    dirname(createRequire(import.meta.url).resolve("typescript/package.json")),
    "bin",
    "tsc",
  );
  const options = "--noEmit --strict --target es2022 --jsx react-jsx --lib es2022,dom,dom.iterable";
  const typesFor = (module: string, resolution: string, file = "smoke.ts"): Promise<string> =>
    runOrThrow(
      "node",
      [tsc, ...options.split(" "), "--module", module, "--moduleResolution", resolution, file],
      workdir,
    );
  const [imported, shared] = await Promise.all([
    runOrThrow("node", ["smoke.mjs"], workdir),
    runOrThrow("node", ["shared.mjs"], workdir),
    typesFor("esnext", "bundler"),
    typesFor("nodenext", "nodenext"),
  ]);
  process.stdout.write(imported + shared);

  // npm leaves an optional peer out, or this fails.
  await runOrThrow(
    "npm",
    ["uninstall", "--no-audit", "--no-fund", "--ignore-scripts", OPTIONAL_PEER.name],
    workdir,
  );
  if (existsSync(join(workdir, "node_modules", OPTIONAL_PEER.name)))
    throw new Error(`npm installs ${OPTIONAL_PEER.name} for an app that does not ask for it`);
  const others: Entries = { modules: OPTIONAL_PEER.others, styles: [] };
  writeProjectFile("without.mjs", runtimeCheck(others));
  writeProjectFile("without.ts", typeCheck(others));
  await Promise.all([
    runOrThrow("node", ["without.mjs"], workdir),
    typesFor("esnext", "bundler", "without.ts"),
    typesFor("nodenext", "nodenext", "without.ts"),
  ]);
  process.stdout.write(`without ${OPTIONAL_PEER.name}: ${others.modules.join(", ")} OK\n`);
  process.stdout.write(
    `install smoke OK: ${entries.modules.length} modules with types, ${entries.styles.length} style sheets, ${oldest ? "oldest" : "newest"} peers\n`,
  );
  if (!process.argv.includes("--keep")) {
    rmSync(workdir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
};

if (import.meta.main) await main();
