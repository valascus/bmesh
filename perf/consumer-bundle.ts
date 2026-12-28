/**
 * Consumer bundle-cost measurement (R-NFR-07, PF-BUNDLE context).
 *
 * `perf/check-bundle.ts` gzips the whole unminified dist entry plus its chunks, so it prices every
 * export (and every JSDoc comment) whether or not a consumer imports it. This script measures what
 * a consumer pays: each scenario is bundled with `Bun.build` (minified, tree-shaken,
 * `NODE_ENV=production`, `react` / `react-dom` external) against the built `dist` of each package,
 * and the output is gzipped (level 9) and brotli-compressed (quality 11).
 *
 *   bun perf/consumer-bundle.ts                    # table for the current checkout
 *   bun perf/consumer-bundle.ts --root <dir>       # measure another checkout (e.g. a baseline worktree)
 *   bun perf/consumer-bundle.ts --json <file>      # also write the result as JSON
 *   bun perf/consumer-bundle.ts --breakdown        # per-source-subdir minified sizes (from src, not dist)
 *   bun perf/consumer-bundle.ts --breakdown --by-file   # same, one row per source file
 *   bun perf/consumer-bundle.ts --editing          # what each source file of editing adds to a-typical
 *   bun perf/consumer-bundle.ts --record           # rewrite perf/bundle-baseline.json (v2) from this checkout
 *
 * The PF-BUNDLE gate itself is perf/compare-perf.ts over the `--json` output (caps, and the +2%
 * ratchet against perf/bundle-baseline.json); this script only measures and records.
 *
 * Build first: `bun run build:packages`. Scenarios:
 *   a-typical      createGrid + InMemoryAdapter (core) and BMesh + useGridApi (react), one grid rendered
 *   a-server       BMesh + useGridApi with an adapter that the app wrote for its server, no
 *                  `InMemoryAdapter`: what a grid on a server pays (report only)
 *   b-core-only    createGrid + InMemoryAdapter
 *   g-core-features b-core-only with the opt-in features turned on (report only)
 *   p-product-page  what a real page uses of core and react (PF-BUNDLE-PAGE: council r5 V1, r8 Z3).
 *                  Without a server adapter
 *   p-without-*    the same page without one of its parts: the difference is what the part costs
 *                  (report only)
 *   q-product-ui   p with the filter, chip, bulk and select-all parts of base-ui; `@base-ui/react` is
 *                  left out (report only)
 *   q-wired-by-hand, q-data-grid  p with every part that `<DataGrid>` of base-ui puts together, wired by
 *                  hand and by `<DataGrid>`; `@base-ui/react` is left out (report only)
 *   s-product-columns p with everything of P8-d: column menu, "+", chooser and toolbar parts of base-ui
 *                  with their models; `@base-ui/react` is left out (a gate of its own, council r8, Z3)
 *   t-columns-model p with `useColumnChooser` and `useToolbarModel` alone, for an app with its own
 *                  design system (report only)
 *   u-editing-*    a-typical with cell editing, with creating items, with both, with the rows of a form, and
 *                  with all three (council r9, Y3; report only: ADR-0028 caps `@bmesh/editing` by the bytes
 *                  that it adds)
 *   o-*            p with one of the optional parts that a page may add (PF-BUNDLE-OPT-IN)
 *   u-everything   s with all of those and all of @bmesh/editing (report only: the owner is told, r9)
 *   v-server-grid  one list of columns and an adapter of the app: no rows in memory (report only)
 *   v-local-rows   the same grid with `useLocalRows`: the difference is what local rows cost (report only)
 *   d-canary       `import { useGridApi } from "@bmesh/react"` alone, core bundled in (report only: it can
 *                  never be smaller than createGrid)
 *   e-canary-react the same import with `@bmesh/core` and its internal entry external (PF-BUNDLE-CANARY: React tree-shaking)
 *   f-canary-core  `import { GridConfigError } from "@bmesh/core"` alone (PF-BUNDLE-CANARY: module-level
 *                  code that every core import would drag in)
 *   c-core-full    `export * from "@bmesh/core"` (every export kept alive)
 *   c-react-full   `export * from "@bmesh/react"` (every export kept alive, core bundled in)
 *
 * Read-only with respect to budgets: it writes nothing but the optional `--json` file.
 */
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";
import { entryGzipBytes } from "./check-bundle.ts";

export interface ScenarioSize {
  readonly scenario: string;
  readonly minBytes: number;
  readonly gzipBytes: number;
  readonly brotliBytes: number;
}

interface PagePart {
  /** What the page imports for it, by package. */
  readonly core?: string;
  readonly react?: string;
  /** What it passes to `useGridApi`. */
  readonly option: string;
  /** What it passes to `<BMesh>`. */
  readonly prop?: string;
  /** A statement after `useGridApi`. */
  readonly use?: string;
}

/**
 * The optional parts of the product page (council r5, V1; r8, Z3). `unused-parts.test.ts` fails when a
 * part has landed and is not here.
 */
const PAGE_PARTS = {
  "child-rows": { core: "childRows", option: "childRows: childRows()" },
  "saved-views": {
    core: "viewState",
    react: "useViewState",
    option: "viewState: viewState()",
    use: "globalThis.__view = useViewState(api);",
  },
  search: { core: "querySurface", option: "querySurface: querySurface()" },
  "live-updates": { core: "deferredLive", option: "live: deferredLive()" },
  checkboxes: { react: "selectionColumn", option: "columns: [selectionColumn()]" },
  totals: {
    core: "totals",
    react: "TotalsFooter",
    option: `totals: totals({ columns: ["id"] })`,
    prop: "footer: createElement(TotalsFooter)",
  },
} as const satisfies Readonly<Record<string, PagePart>>;

/** Parts that a page may add to it, each with a recorded size (PF-BUNDLE-OPT-IN; council r9, Y3). */
const OPT_IN = {
  "block-export": { core: "blockExport", option: "exporter: blockExport()" },
  "cell-copy": { react: "cellCopy", option: "copier: cellCopy()" },
  "open-row": { core: "trackOpenRow", option: "openRow: trackOpenRow()" },
  "keep-on-top": { core: "keepOnTop", option: "keepOnTop: keepOnTop()" },
  "column-groups": {
    react: "columnGroups",
    option: 'columnGroups: columnGroups([{ id: "all", columns: ["id"] }])',
  },
} as const satisfies Readonly<Record<string, PagePart>>;

const importsOf = (parts: readonly PagePart[]): string =>
  (["core", "react"] as const)
    .map((name) => [name, parts.flatMap((part) => part[name] ?? [])] as const)
    .filter(([, names]) => names.length > 0)
    .map(([name, names]) => `import { ${names.join(", ")} } from "@bmesh/${name}";`)
    .join(" ");

/** The scenario of the page without each part. */
export const WITHOUT_PART: Readonly<Record<string, string>> = Object.fromEntries(
  Object.keys(PAGE_PARTS).map((part) => [part, `p-without-${part}`]),
);

/** What a real page uses of core and react, with elements of its own before the grid. */
const productPage = (
  imports = "",
  elements = "",
  without?: string,
  more: { readonly options?: string; readonly props?: string; readonly grid?: string } = {},
): string => {
  const parts: readonly PagePart[] = Object.entries(PAGE_PARTS)
    .filter(([name]) => name !== without)
    .map(([, part]) => part);
  const names = (key: "core" | "react", own: string) =>
    [own, ...parts.flatMap((part) => part[key] ?? [])].join(", ");
  return `
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { ${names("core", "InMemoryAdapter")} } from "@bmesh/core";
import { ${names("react", "BMesh, useGridApi")} } from "@bmesh/react";
${imports}
const columns = [{ id: "id", field: "id", header: "Id" }, { id: "name", field: "name", header: "Name" }];
const getRowId = (row) => String(row.id);
const adapter = new InMemoryAdapter({ rows: [{ id: 1, name: "a" }], columns, getRowId });
const App = () => {
  const api = useGridApi({ adapter, getRowId, ${parts.map((part) => part.option).join(", ")}, ${more.options ?? ""} });
  ${parts.map((part) => part.use ?? "").join("")}
  return createElement("main", null, ${elements}createElement(${more.grid ?? "BMesh"}, { ${["api", ...parts.flatMap((part) => part.prop ?? []), more.props ?? ""].join(", ")} }));
};
createRoot(document.getElementById("app")).render(createElement(App));
`;
};

const ACTIONS = `const rowActions = [{ id: "open", label: "Open", scope: "row", requiresConfirm: true, onClick: () => {} }];
const bulkActions = [{ id: "send", label: "Send", scope: "bulk", onClick: () => {} }];`;

/** The parts of `<DataGrid>`, as an app wires them itself. */
const BY_HAND = `import { BMeshBulkToolbar, BMeshColumnFilterControl, BMeshColumnHeaderControls, BMeshConfirmDialog, BMeshContextMenu, BMeshSelectAllBanner, DefaultFilterChipBar } from "@bmesh/base-ui";
import { BMeshToolbar, useConfirmDialogState, useContextMenuState, useSelectionBanner } from "@bmesh/react";
import { Fragment, useState } from "react";
${ACTIONS}
const Wired = (props) => {
  const { api } = props;
  const confirm = useConfirmDialogState(api);
  const { menu, close } = useContextMenuState(api);
  const banner = useSelectionBanner(api);
  const [message, setMessage] = useState("");
  return createElement(Fragment, null,
    createElement(BMeshToolbar, { api, bulkActions, requestConfirm: confirm.request, onAnnounce: setMessage, renderStart: (context) => createElement(DefaultFilterChipBar, { context }), renderEnd: (context) => createElement(BMeshBulkToolbar, { context }) }),
    createElement(BMeshSelectAllBanner, { context: banner }),
    createElement(BMesh, { ...props, requestConfirm: confirm.request, renderColumnHeaderControls: (context) => createElement(BMeshColumnHeaderControls, { context }), renderColumnFilterControl: (context) => createElement(BMeshColumnFilterControl, { context }) }),
    menu ? createElement(BMeshContextMenu, { api, menu, close, resolveRowActions: () => rowActions, requestConfirm: confirm.request }) : null,
    createElement(BMeshConfirmDialog, { state: confirm }),
    createElement("div", { "aria-live": "polite" }, message));
};`;

/** Everything of P8-d: column menu, "+", chooser and toolbar parts. */
const COLUMN_PARTS = `import { BMeshColumnChooser, BMeshColumnHeaderControls, BMeshToolbarCustomise, BMeshToolbarFilters, BMeshToolbarGroups, BMeshToolbarSearch, BMeshToolbarSort } from "@bmesh/base-ui"; import { useToolbarModel } from "@bmesh/react";
const parts = [BMeshColumnChooser, BMeshToolbarCustomise, BMeshToolbarFilters, BMeshToolbarGroups, BMeshToolbarSearch, BMeshToolbarSort];
const Toolbar = ({ api }) => { const model = useToolbarModel(api); return parts.map((part) => createElement(part, { key: part.name, api, model })); };`;
const COLUMN_PROPS = `renderColumnHeaderControls: (context) => createElement(BMeshColumnHeaderControls, { context, insert: true })`;

/** One grid with nothing optional. */
const typicalGrid = (
  app = "const App = () => createElement(BMesh, { api: useGridApi({ adapter, getRowId }) });",
  imports = "",
): string => `
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { createGrid, InMemoryAdapter } from "@bmesh/core";
import { BMesh, useGridApi } from "@bmesh/react";
${imports}
const columns = [{ id: "id", field: "id", header: "Id" }, { id: "name", field: "name", header: "Name" }];
const getRowId = (row) => String(row.id);
const adapter = new InMemoryAdapter({ rows: [{ id: 1, name: "a" }], columns, getRowId });
globalThis.__headless = createGrid({ adapter, getRowId });
${app}
createRoot(document.getElementById("app")).render(createElement(App));
`;

/** One grid with nothing optional, on an adapter that the app wrote for its server. */
const serverGrid = `
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { BMesh, useGridApi } from "@bmesh/react";
const columns = [{ id: "id", field: "id", header: "Id" }, { id: "name", field: "name", header: "Name" }];
const getRowId = (row) => String(row.id);
const read = async (path, query, signal) =>
  (await fetch("/rows/" + path, { method: "POST", body: JSON.stringify(query), signal })).json();
const adapter = {
  getSchema: () => Promise.resolve({ columns }),
  getRows: (query, signal) => read("list", query, signal),
};
const App = () => createElement(BMesh, { api: useGridApi({ adapter, getRowId }) });
createRoot(document.getElementById("app")).render(createElement(App));
`;

/** The same grid with `@bmesh/editing` (council r9, Y3): cells, new items, or both. */
const editingGrid = (parts: { readonly cells?: boolean; readonly items?: boolean }): string => {
  const core = [parts.cells && "createEditChannel", parts.items && "createDraftStore"];
  const react = [
    ...(parts.cells ? ["CellEditing", "useCellEditing"] : []),
    ...(parts.items ? ["DraftBand", "useDraftSession"] : []),
  ];
  return typicalGrid(
    `${parts.cells ? "const channel = createEditChannel();" : ""}
${parts.items ? 'const source = createDraftStore({ empty: () => ({ id: "", name: "" }) });' : ""}
const source_ = ${parts.cells ? "channel.connect(adapter)" : "adapter"};
const App = () => {
  const api = useGridApi({ adapter: source_, getRowId });
  const parts = [];
  ${parts.cells ? 'const cells = useCellEditing({ api, channel, onCellEdit: async () => {} }); parts.push(createElement(CellEditing, { key: "cells", session: cells }));' : ""}
  ${parts.items ? 'const items = useDraftSession({ api, source, onCreate: async () => ({ created: [] }) }); parts.push(createElement(DraftBand, { key: "items", session: items }));' : ""}
  return createElement(BMesh, { api, overlay: parts });
};`,
    `import { ${core.filter(Boolean).join(", ")} } from "@bmesh/editing";
import { ${react.join(", ")} } from "@bmesh/editing/react";`,
  );
};

/** The lines of a form in a grid. The source, and so the form library, is the app's. */
const ROW_IMPORTS = `import { connectRows } from "@bmesh/editing";
import { RowEditing, useRowEditing } from "@bmesh/editing/react";`;
const ROWS = `const rows = connectRows({ source: globalThis.__form, columns });
const Lines = () => {
  const api = useGridApi({ adapter: rows.adapter, getRowId: rows.getRowId });
  const session = useRowEditing({ api, rows, newRow: () => ({ id: "", name: "" }) });
  return createElement(BMesh, { api, overlay: createElement(RowEditing, { session }) });
};`;

/** One list of columns for a grid; `adapter` is an expression in its component. */
const oneListGrid = (adapter: string, imports = ""): string => `
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { BMesh, defineColumns, useGridApi } from "@bmesh/react";
${imports}
const columns = defineColumns([{ field: "id", type: "string" }, { field: "name", type: "string" }]);
const getRowId = (row) => row.id;
const App = ({ source }) => {
  const adapter = ${adapter};
  return createElement(BMesh, { api: useGridApi({ adapter, columns, getRowId }) });
};
createRoot(document.getElementById("app")).render(createElement(App, { source: globalThis.__source }));
`;

/** The scenarios of `@bmesh/editing`; what they cost is their size less `a-typical`. */
export const EDITING_SCENARIOS = [
  "u-editing-cells",
  "u-editing-items",
  "u-editing-both",
  "u-editing-rows",
  "u-editing-all",
] as const;

const ENTRIES: Readonly<Record<string, string>> = {
  "a-typical": typicalGrid(),
  "a-server": serverGrid,
  "u-editing-cells": editingGrid({ cells: true }),
  "u-editing-items": editingGrid({ items: true }),
  "u-editing-both": editingGrid({ cells: true, items: true }),
  "u-editing-rows": typicalGrid(`${ROWS}\nconst App = Lines;`, ROW_IMPORTS),
  "u-editing-all": `${ROW_IMPORTS}
${editingGrid({ cells: true, items: true })}
${ROWS}
createRoot(document.getElementById("lines")).render(createElement(Lines));
`,
  "b-core-only": `
import { createGrid, InMemoryAdapter } from "@bmesh/core";

const columns = [{ id: "id", field: "id", header: "Id" }];
const getRowId = (row) => String(row.id);
const adapter = new InMemoryAdapter({ rows: [{ id: 1 }], columns, getRowId });
globalThis.__grid = createGrid({ adapter, getRowId });
`,
  // Report only (council r4): core with its opt-in features on.
  "g-core-features": `
import { childRows, createGrid, InMemoryAdapter, scopedSelection, viewState } from "@bmesh/core";

const columns = [{ id: "id", field: "id", header: "Id" }];
const getRowId = (row) => String(row.id);
const adapter = new InMemoryAdapter({ rows: [{ id: 1 }], columns, getRowId });
const options = { childRows: childRows(), selection: scopedSelection(), viewState: viewState() };
globalThis.__grid = createGrid({ adapter, getRowId, ...options });
`,
  "p-product-page": productPage(),
  ...Object.fromEntries(
    Object.entries(WITHOUT_PART).map(([part, scenario]) => [scenario, productPage("", "", part)]),
  ),
  "q-product-ui": productPage(
    `import { BMeshBulkToolbar, BMeshColumnHeaderControls, BMeshSelectAllBanner, DefaultFilterChipBar } from "@bmesh/base-ui";`,
    `...[BMeshBulkToolbar, BMeshColumnHeaderControls, BMeshSelectAllBanner, DefaultFilterChipBar].map((part) => createElement(part, { key: part.name, api })), `,
  ),
  "q-wired-by-hand": productPage(BY_HAND, "", undefined, { grid: "Wired" }),
  "q-data-grid": productPage(
    `import { DataGrid } from "@bmesh/base-ui";\n${ACTIONS}`,
    "",
    undefined,
    { grid: "DataGrid", props: "rowActions, bulkActions" },
  ),
  "s-product-columns": productPage(COLUMN_PARTS, `createElement(Toolbar, { api }), `, undefined, {
    props: COLUMN_PROPS,
  }),
  "t-columns-model": productPage(
    `import { useColumnChooser, useToolbarModel } from "@bmesh/react";
const Models = ({ api }) => { globalThis.__models = [useColumnChooser(api), useToolbarModel(api)]; return null; };`,
    `createElement(Models, { api }), `,
  ),
  ...Object.fromEntries(
    Object.entries(OPT_IN).map(([name, part]) => [
      `o-${name}`,
      productPage(importsOf([part]), "", undefined, { options: part.option }),
    ]),
  ),
  "u-everything": productPage(
    `${COLUMN_PARTS} ${importsOf(Object.values(OPT_IN))}
import * as editing from "@bmesh/editing"; import * as editingParts from "@bmesh/editing/react";
globalThis.__editing = [editing, editingParts];`,
    `createElement(Toolbar, { api }), `,
    undefined,
    {
      options: Object.values(OPT_IN)
        .map(({ option }) => option)
        .join(", "),
      props: COLUMN_PROPS,
    },
  ),
  "v-server-grid": oneListGrid("source"),
  "v-local-rows": oneListGrid(
    "useLocalRows({ rows: source, columns, getRowId })",
    `import { useLocalRows } from "@bmesh/react";`,
  ),
  "d-canary": `
import { useGridApi } from "@bmesh/react";
globalThis.__canary = useGridApi;
`,
  "e-canary-react": `
import { useGridApi } from "@bmesh/react";
globalThis.__canary = useGridApi;
`,
  "f-canary-core": `
import { GridConfigError } from "@bmesh/core";
globalThis.__canary = GridConfigError;
`,
  "c-core-full": `export * from "@bmesh/core";\n`,
  "c-react-full": `export * from "@bmesh/react";\n`,
};

const EXTERNAL = ["react", "react-dom", "react/*", "react-dom/*"];
/** Externals on top of `EXTERNAL`, per scenario. */
const EXTRA_EXTERNAL: Readonly<Record<string, readonly string[]>> = {
  "e-canary-react": ["@bmesh/core", "@bmesh/core/internal"],
  "q-product-ui": ["@base-ui/react", "@base-ui/react/*"],
  "q-wired-by-hand": ["@base-ui/react", "@base-ui/react/*"],
  "q-data-grid": ["@base-ui/react", "@base-ui/react/*"],
  "s-product-columns": ["@base-ui/react", "@base-ui/react/*"],
  "u-everything": ["@base-ui/react", "@base-ui/react/*"],
};

const compress = (text: string, scenario: string, minBytes: number): ScenarioSize => ({
  scenario,
  minBytes,
  gzipBytes: gzipSync(text, { level: 9 }).length,
  brotliBytes: brotliCompressSync(text, {
    params: { [constants.BROTLI_PARAM_QUALITY]: 11 },
  }).length,
});

/** Source-entry resolution for the per-module breakdown builds only. */
const srcPlugin = (root: string): Bun.BunPlugin => ({
  name: "bmesh-src-resolve",
  setup(build) {
    build.onResolve({ filter: /^@bmesh\/(core|react|base-ui|editing)$/ }, (args) => ({
      path: join(root, "packages", args.path.slice("@bmesh/".length), "src", "index.ts"),
    }));
    build.onResolve({ filter: /^@bmesh\/core\/internal$/ }, () => ({
      path: join(root, "packages", "core", "src", "internal", "index.ts"),
    }));
    build.onResolve({ filter: /^@bmesh\/editing\/react$/ }, () => ({
      path: join(root, "packages", "editing", "src", "react", "index.ts"),
    }));
  },
});

/**
 * A scratch consumer project whose `node_modules/@bmesh/{core,react,base-ui,editing}` are junctions to the
 * workspace packages, so `@bmesh/*` resolves as it does for an installed consumer: through each
 * package's `exports` map to `dist`, with its `sideEffects` field honoured.
 */
const makeConsumerProject = (root: string): string => {
  const dir = mkdtempSync(join(tmpdir(), "bmesh-consumer-"));
  mkdirSync(join(dir, "node_modules", "@bmesh"), { recursive: true });
  for (const pkg of ["core", "react", "base-ui", "editing"]) {
    symlinkSync(join(root, "packages", pkg), join(dir, "node_modules", "@bmesh", pkg), "junction");
  }
  return dir;
};

const bundle = async (
  entryFile: string,
  srcRoot: string | undefined,
  metafile: boolean,
  extraExternal: readonly string[] = [],
): Promise<{ text: string; metafile?: Bun.BuildMetafile }> => {
  const result = await Bun.build({
    entrypoints: [entryFile],
    minify: true,
    target: "browser",
    format: "esm",
    external: [...EXTERNAL, ...extraExternal],
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    plugins: srcRoot === undefined ? [] : [srcPlugin(srcRoot)],
    metafile,
  });
  if (!result.success) {
    throw new Error(`bundle failed: ${result.logs.map((log) => String(log)).join("\n")}`);
  }
  const output = result.outputs.find((o) => o.kind === "entry-point") ?? result.outputs[0]!;
  return metafile
    ? { text: await output.text(), metafile: result.metafile }
    : { text: await output.text() };
};

/**
 * Fails when `packages/react/dist` is not the published build (tsdown plus React Compiler). Any other
 * output, such as per-module `tsc` files, tree-shakes better and reads several KB too small.
 */
const assertPublishedBuild = (root: string): void => {
  const file = join(root, "packages/react/dist/index.js");
  if (!existsSync(file) || !readFileSync(file, "utf8").includes("react/compiler-runtime")) {
    throw new Error(`${file} is not the published build. Run \`bun run build:packages\` first.`);
  }
};

export const measureConsumerBundles = async (root: string): Promise<readonly ScenarioSize[]> => {
  assertPublishedBuild(root);
  const dir = makeConsumerProject(root);
  try {
    const sizes: ScenarioSize[] = [];
    for (const [scenario, source] of Object.entries(ENTRIES)) {
      const file = join(dir, `${scenario}.js`);
      writeFileSync(file, source);
      const { text } = await bundle(file, undefined, false, EXTRA_EXTERNAL[scenario]);
      sizes.push(compress(text, scenario, Buffer.byteLength(text)));
    }
    return sizes;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

export interface ModuleSize {
  readonly module: string;
  readonly minBytes: number;
}

/**
 * Per-source-file minified bytes for one scenario, bundled from `src` (the dist is a single flat
 * file, so a metafile of it carries no per-module information). Grouped to `packages/<pkg>/src/<dir>`.
 * Source builds skip the React Compiler pass the react dist gets, so react totals differ slightly.
 */
export const measureBreakdown = async (
  root: string,
  scenario: string,
  byFile = false,
): Promise<readonly ModuleSize[]> => {
  const dir = mkdtempSync(join(tmpdir(), "bmesh-consumer-"));
  try {
    const file = join(dir, `${scenario}.tsx`);
    writeFileSync(file, ENTRIES[scenario]!);
    const { metafile } = await bundle(file, root, true);
    const groups = new Map<string, number>();
    for (const output of Object.values(metafile!.outputs)) {
      for (const [input, info] of Object.entries(output.inputs)) {
        const abs = resolve(root, input);
        const rel = relative(root, abs).split(sep).join("/");
        const parts = rel.split("/");
        let key = rel;
        if (byFile) {
          key = rel;
        } else if (parts[0] === "packages" && parts[2] === "src") {
          key =
            parts.length > 4
              ? parts.slice(0, 4).join("/")
              : parts.slice(0, 3).join("/") + "/(root)";
        } else if (parts[0] === "node_modules") {
          key = parts.slice(0, 2).join("/");
        }
        groups.set(key, (groups.get(key) ?? 0) + info.bytesInOutput);
      }
    }
    return [...groups.entries()]
      .map(([module, minBytes]) => ({ module, minBytes }))
      .sort((a, b) => b.minBytes - a.minBytes);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

/** Whole-dist gzip (perf/check-bundle.ts), recorded for reference only. */
const wholeDistBytes = (
  root: string,
): { wholeDistCoreGzipBytes: number; wholeDistReactGzipBytes: number } => ({
  wholeDistCoreGzipBytes: entryGzipBytes(join(root, "packages/core/dist/index.js")),
  wholeDistReactGzipBytes: entryGzipBytes(join(root, "packages/react/dist/index.js")),
});

/** Bytes that each optional part adds to the product page. */
export const optInSizes = (
  sizes: readonly Pick<ScenarioSize, "scenario" | "gzipBytes" | "minBytes">[],
  of: "gzipBytes" | "minBytes",
): Readonly<Record<string, number>> => {
  const sizeOf = (scenario: string) => sizes.find((size) => size.scenario === scenario)?.[of];
  const page = sizeOf("p-product-page");
  return Object.fromEntries(
    Object.keys(OPT_IN).flatMap((part) => {
      const whole = sizeOf(`o-${part}`);
      return page === undefined || whole === undefined ? [] : [[part, whole - page]];
    }),
  );
};

/** Bytes that each part adds to the product page: the page less the page without it. */
export const partSizes = (
  sizes: readonly Pick<ScenarioSize, "scenario" | "gzipBytes" | "minBytes">[],
  of: "gzipBytes" | "minBytes" = "gzipBytes",
): Readonly<Record<string, number>> => {
  const sizeOf = (scenario: string) => sizes.find((size) => size.scenario === scenario)?.[of];
  const page = sizeOf("p-product-page");
  return Object.fromEntries(
    Object.entries(WITHOUT_PART).flatMap(([part, scenario]) => {
      const rest = sizeOf(scenario);
      return page === undefined || rest === undefined ? [] : [[part, page - rest]];
    }),
  );
};

/** Bytes that editing adds to the typical grid, by scenario. */
export const editingSizes = (
  sizes: readonly Pick<ScenarioSize, "scenario" | "gzipBytes" | "minBytes">[],
  of: "gzipBytes" | "minBytes" = "gzipBytes",
): Readonly<Record<string, number>> => {
  const sizeOf = (scenario: string) => sizes.find((size) => size.scenario === scenario)?.[of];
  const typical = sizeOf("a-typical");
  return Object.fromEntries(
    EDITING_SCENARIOS.flatMap((scenario) => {
      const size = sizeOf(scenario);
      return typical === undefined || size === undefined ? [] : [[scenario, size - typical]];
    }),
  );
};

/** Minified bytes that each source file adds to the typical grid in one of these scenarios. */
export const measureEditingModules = async (
  root: string,
  scenario: (typeof EDITING_SCENARIOS)[number],
): Promise<readonly ModuleSize[]> => {
  const [typical, modules] = await Promise.all([
    measureBreakdown(root, "a-typical", true),
    measureBreakdown(root, scenario, true),
  ]);
  const before = new Map(typical.map(({ module, minBytes }) => [module, minBytes]));
  return modules
    .map(({ module, minBytes }) => ({ module, minBytes: minBytes - (before.get(module) ?? 0) }))
    .filter(({ module, minBytes }) => minBytes > 20 && module.startsWith("packages/"));
};

const kb = (bytes: number): string => (bytes / 1024).toFixed(1);

const main = async (): Promise<number> => {
  const args = process.argv.slice(2);
  const valueOf = (flag: string): string | undefined => {
    const index = args.indexOf(flag);
    return index >= 0 ? args[index + 1] : undefined;
  };
  const root = resolve(valueOf("--root") ?? process.cwd());
  const sizes = await measureConsumerBundles(root);

  process.stdout.write(`consumer bundle cost (minified, tree-shaken, production) for ${root}\n`);
  process.stdout.write("scenario                min KB   gzip KB  brotli KB\n");
  for (const s of sizes) {
    process.stdout.write(
      `${s.scenario.padEnd(22)} ${kb(s.minBytes).padStart(7)} ${kb(s.gzipBytes).padStart(9)} ${kb(s.brotliBytes).padStart(10)}\n`,
    );
  }

  process.stdout.write("parts of p-product-page (gzip bytes, the page less the page without it)\n");
  for (const [part, bytes] of Object.entries(partSizes(sizes))) {
    process.stdout.write(`  ${part.padEnd(14)} ${String(bytes).padStart(6)}  ${kb(bytes)} KB\n`);
  }

  process.stdout.write("@bmesh/editing on a-typical (gzip bytes, the difference)\n");
  for (const [scenario, bytes] of Object.entries(editingSizes(sizes))) {
    process.stdout.write(
      `  ${scenario.padEnd(16)} ${String(bytes).padStart(6)}  ${kb(bytes)} KB\n`,
    );
  }

  process.stdout.write("parts that a page may add (bytes over p-product-page: minified, gzip)\n");
  const gzipped = optInSizes(sizes, "gzipBytes");
  for (const [part, bytes] of Object.entries(optInSizes(sizes, "minBytes"))) {
    const packed = String(gzipped[part]).padStart(6);
    process.stdout.write(`  ${part.padEnd(14)} ${String(bytes).padStart(6)} ${packed}\n`);
  }

  const jsonFile = valueOf("--json");
  if (jsonFile !== undefined) {
    mkdirSync(resolve(jsonFile, ".."), { recursive: true });
    writeFileSync(jsonFile, `${JSON.stringify(sizes, null, 2)}\n`);
  }

  if (args.includes("--record")) {
    const git = (...gitArgs: string[]): string =>
      spawnSync("git", gitArgs, { cwd: root, encoding: "utf8" }).stdout.trim();
    const gz = (scenario: string): number => sizes.find((s) => s.scenario === scenario)!.gzipBytes;
    const file = join(root, "perf", "bundle-baseline.json");
    const out = {
      schema: 2,
      note: "PF-BUNDLE v2 baseline (R-NFR-07, council budgets r3): gzip level 9 bytes of the consumer bundles of perf/consumer-bundle.ts. A PR may add at most 2% over it unless it is a phase-landing PR within its allowance (perf/bundle-allowances.json).",
      commit: git("rev-parse", "HEAD"),
      date: new Date().toISOString(),
      bun: Bun.version,
      measurement: "perf/consumer-bundle.ts",
      aTypicalGzipBytes: gz("a-typical"),
      bCoreOnlyGzipBytes: gz("b-core-only"),
      canaryReactGzipBytes: gz("e-canary-react"),
      canaryCoreGzipBytes: gz("f-canary-core"),
      reportOnly: {
        useGridApiWithCoreGzipBytes: gz("d-canary"),
        cFullCoreGzipBytes: gz("c-core-full"),
        cFullReactGzipBytes: gz("c-react-full"),
        ...wholeDistBytes(root),
      },
      scenarios: Object.fromEntries(
        sizes.map((s) => [
          s.scenario,
          { minBytes: s.minBytes, gzipBytes: s.gzipBytes, brotliBytes: s.brotliBytes },
        ]),
      ),
    };
    writeFileSync(file, `${JSON.stringify(out, null, 2)}\n`);
    process.stdout.write(`recorded ${relative(process.cwd(), file)} at ${out.commit}\n`);
  }

  if (args.includes("--editing")) {
    for (const scenario of EDITING_SCENARIOS) {
      const modules = await measureEditingModules(root, scenario);
      const total = modules.reduce((sum, m) => sum + m.minBytes, 0);
      process.stdout.write(
        `\nminified bytes on a-typical, ${scenario} (from src, ${kb(total)} KB)\n`,
      );
      for (const m of modules) {
        process.stdout.write(`${String(m.minBytes).padStart(8)}  ${m.module}\n`);
      }
    }
  }

  if (args.includes("--breakdown")) {
    const byFile = args.includes("--by-file");
    const limit = byFile ? 40 : 25;
    for (const scenario of ["a-typical", "b-core-only", "c-core-full", "c-react-full"]) {
      const modules = await measureBreakdown(root, scenario, byFile);
      const total = modules.reduce((sum, m) => sum + m.minBytes, 0);
      process.stdout.write(
        `\nper-module minified bytes, ${scenario} (from src, total ${kb(total)} KB)\n`,
      );
      for (const m of modules.slice(0, limit)) {
        process.stdout.write(`${kb(m.minBytes).padStart(8)} KB  ${m.module}\n`);
      }
    }
  }
  return 0;
};

if (import.meta.main) process.exit(await main());
