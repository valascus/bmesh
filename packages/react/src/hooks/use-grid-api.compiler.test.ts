// @vitest-environment node

import { readdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "@typescript/typescript6";
import { describe, expect, it } from "vitest";

// `@babel/core` ships no types (and `@types/babel__core` is not a dependency); type the one call.
const { transformAsync } = createRequire(import.meta.url)("@babel/core") as {
  transformAsync: (code: string, options: object) => Promise<{ code?: string | null } | null>;
};

const sourcePath = fileURLToPath(new URL("./use-grid-api.ts", import.meta.url));

interface CompilerEvent {
  readonly kind: string;
  readonly fnLoc?: { readonly start?: { readonly line?: number } };
  readonly reason?: string;
  readonly detail?: { readonly reason?: string; readonly options?: { readonly reason?: string } };
}

/**
 * The compiler reads the package in two forms. The published dist is compiled from tsdown's output,
 * where JSX is already `_jsx(...)` calls (tsdown.config.ts). Vite compiles the examples, and the
 * package's sources with them, with the JSX still there (apps/examples/vite.config.ts).
 */
type Form = "dist" | "source";

const compile = async (
  path: string,
  form: Form,
): Promise<{ events: CompilerEvent[]; code: string }> => {
  const js = ts.transpileModule(await readFile(path, "utf8"), {
    compilerOptions: {
      target: ts.ScriptTarget.ESNext,
      module: ts.ModuleKind.ESNext,
      jsx: form === "dist" ? ts.JsxEmit.ReactJSX : ts.JsxEmit.Preserve,
    },
    fileName: path,
  }).outputText;
  const events: CompilerEvent[] = [];
  const result = await transformAsync(js, {
    filename: path.replace(/\.tsx?$/, ".js"),
    babelrc: false,
    configFile: false,
    parserOpts: { plugins: ["jsx"] },
    plugins: [
      [
        "babel-plugin-react-compiler",
        {
          panicThreshold: "none",
          logger: {
            logEvent: (_file: string | null, event: CompilerEvent) => events.push(event),
          },
        },
      ],
    ],
  });
  return { events, code: result?.code ?? "" };
};

const repo = fileURLToPath(new URL("../../../../", import.meta.url));

const sourcesIn = async (dir: string): Promise<string[]> =>
  (await readdir(join(repo, dir), { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile() && /(?<!\.d|\.test|\.harness)\.tsx?$/.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name));

describe("useGridApi under the React Compiler (R-NFR-05)", () => {
  it("T-LC-07a compiles with babel-plugin-react-compiler and no bailout", async () => {
    // The build runs the compiler on tsdown's JS output (tsdown.config.ts `compileReactDist`), so
    // strip the types first and then apply the same plugin, failing on any diagnostic.
    const js = ts.transpileModule(await readFile(sourcePath, "utf8"), {
      compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext },
      fileName: sourcePath,
    }).outputText;
    const events: CompilerEvent[] = [];
    const result = await transformAsync(js, {
      filename: sourcePath.replace(/\.ts$/, ".js"),
      babelrc: false,
      configFile: false,
      plugins: [
        [
          "babel-plugin-react-compiler",
          {
            panicThreshold: "all_errors",
            logger: {
              logEvent: (_file: string | null, event: CompilerEvent) => events.push(event),
            },
          },
        ],
      ],
    });

    // Exactly one compiled function (the hook itself) and no error/skip/bailout events.
    expect(events.map((event) => event.kind)).toEqual(["CompileSuccess"]);
    expect(result?.code).toContain("react/compiler-runtime");
    // The compiler works for seconds on a quiet computer, and shares a busy one.
  }, 180_000);
});

/**
 * T-LC-07: the files with a function that the compiler leaves unoptimised, each with the reason why
 * it stays. The list only shrinks. "dist only": the function compiles from source, but in the dist
 * form `_jsx("div", { ref })` looks to the compiler like a ref that is passed to a function.
 */
const KNOWN_BAILOUTS: Readonly<Record<string, string>> = {
  "packages/react/src/components/actions-cell.tsx":
    "Must not compile: `runner.isPending` is read in render, and a kept answer never shows pending.",
  "packages/react/src/components/body/body-rows.tsx":
    "Opted out: reads the live viewport in render to choose the columns of entering rows.",
  "packages/react/src/components/body/virtual-row.tsx":
    "An effect leaves `ctx` out of its deps on purpose; `React.memo` already skips this row.",
  "packages/react/src/components/detail-row.tsx":
    "False positive: `measuredHeight.ref` is a state setter, and the compiler takes it for a ref.",
  "packages/react/src/components/grid-toolbar.tsx":
    "Must not compile: the slot context reads `runner.isPending`, and a kept one never shows pending.",
  "packages/react/src/components/group-row.tsx":
    "Opted out: `renderGroupRow` calls `columnCells` in render, which records the row's cells.",
  "packages/react/src/components/header-cell.tsx": "dist only.",
  "packages/react/src/components/header.tsx":
    "Must not compile: sort and snapshot are read from the api in render, after a subscription.",
  "packages/react/src/components/horizontal-window.ts":
    "The selector keeps its last window in a ref (hysteresis); any window it returns covers the view.",
  "packages/react/src/components/parts.tsx":
    "Root: `liveRegion.attach` is taken for a ref. Grid, Body: read the state from the api in render. Overlay: dist only.",
  "packages/react/src/components/totals-footer.tsx":
    "Opted out: renders when totals, columns or texts change, and compiling adds 0.4 KB to a part at its limit.",
  "packages/react/src/components/viewport.tsx": "dist only.",
  "packages/react/src/intent/pending-intents.ts":
    "Compiler limit (`?.` inside `&&`): two effects, nothing to keep, and compiling adds 0.1 KB.",
  "packages/react/src/interactions/use-grid-interactions.ts":
    "False positive: the handlers are made in render with two refs that they read only in events.",
  "packages/react/src/rendering/use-cell-format-composer.ts":
    "Opted out: runs per cell, effects only, nothing to keep, and compiling adds 0.2 KB.",
  "packages/react/src/rendering/use-format-composer.ts":
    "Opted out: runs per row, refs and effects only, nothing to keep, and compiling adds 0.3 KB.",
};

/** A `.ts` file has no JSX: the package's are the same in both forms and compile once. */
const filesIn = async (form: Form): Promise<string[]> => [
  ...(await sourcesIn("packages/react/src")).filter(
    (file) => form === "dist" || file.endsWith(".tsx"),
  ),
  ...(form === "source" ? await sourcesIn("apps/examples/src") : []),
];

/**
 * A store read in render that the compiler keeps for as long as the api is the same one:
 * `if ($[0] !== api) { t0 = api.getState();`. The component shows the first answer for ever.
 */
const FROZEN_READ =
  /if \(\$\[\d+\] !== (?:api|runner)\) \{\s*(?:const )?\w+ = (?:api\.(?:getState|getSnapshot|_\w+)|runner\.isPending)\b.*/g;

describe("the React package and the examples under the React Compiler (R-NFR-05)", () => {
  it("T-LC-07 bails out only in the known files, and keeps no store read made in render", async () => {
    let compiled = 0;
    const bailouts = new Map<string, string>();
    const frozen: string[] = [];
    for (const form of ["dist", "source"] as const) {
      for (const file of await filesIn(form)) {
        const name = relative(repo, file).replaceAll("\\", "/");
        const { events, code } = await compile(file, form);
        for (const [read] of code.matchAll(FROZEN_READ)) frozen.push(`${form} ${name}: ${read}`);
        for (const event of events) {
          if (event.kind === "CompileSuccess") compiled += 1;
          else if (event.kind !== "Timing") {
            const why = event.reason ?? event.detail?.reason ?? event.detail?.options?.reason;
            bailouts.set(name, `${form}: ${why ?? event.kind}`);
          }
        }
      }
    }
    expect(frozen).toEqual([]);
    // The compiler's reasons are in the failure message of a file that is new here.
    const found = [...bailouts.keys()].sort();
    expect(found, JSON.stringify(Object.fromEntries(bailouts), null, 2)).toEqual(
      Object.keys(KNOWN_BAILOUTS),
    );
    // Guards the guard: a list that stopped matching would pass with nothing compiled.
    expect(compiled).toBeGreaterThan(80);
  }, 180_000);
});
