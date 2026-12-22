// @vitest-environment node

import { readdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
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

/** Types stripped, then the compiler, as the builds run it (tsdown.config.ts, vite.config.ts). */
const compile = async (path: string): Promise<CompilerEvent[]> => {
  const js = ts.transpileModule(await readFile(path, "utf8"), {
    compilerOptions: {
      target: ts.ScriptTarget.ESNext,
      module: ts.ModuleKind.ESNext,
      jsx: ts.JsxEmit.ReactJSX,
    },
    fileName: path,
  }).outputText;
  const events: CompilerEvent[] = [];
  await transformAsync(js, {
    filename: path.replace(/\.tsx?$/, ".js"),
    babelrc: false,
    configFile: false,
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
  return events;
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
  });
});

/**
 * T-LC-07 (zero bailouts in the whole package and the examples) is still open: these files have a
 * function the compiler leaves unoptimised. The list only shrinks; T-LC-07 closes when it is empty.
 */
const KNOWN_BAILOUTS = [
  "apps/examples/src/examples/live.tsx",
  "apps/examples/src/examples/perf-memory.tsx",
  "apps/examples/src/examples/shared-scheduler.tsx",
  "packages/react/src/components/actions-cell.tsx",
  "packages/react/src/components/body/body-rows.tsx",
  "packages/react/src/components/body/virtual-row.tsx",
  "packages/react/src/components/detail-row.tsx",
  "packages/react/src/components/grid-toolbar.tsx",
  "packages/react/src/components/group-row.tsx",
  "packages/react/src/components/header-cell.tsx",
  "packages/react/src/components/header.tsx",
  "packages/react/src/components/horizontal-window.ts",
  "packages/react/src/components/parts.tsx",
  "packages/react/src/components/viewport.tsx",
  "packages/react/src/hooks/use-url-state.ts",
  "packages/react/src/intent/pending-intents.ts",
  "packages/react/src/interactions/use-grid-interactions.ts",
  "packages/react/src/rendering/use-cell-format-composer.ts",
  "packages/react/src/rendering/use-format-composer.ts",
];

describe("the React package and the examples under the React Compiler (R-NFR-05)", () => {
  it("bails out only in the known files", async () => {
    const files = [
      ...(await sourcesIn("packages/react/src")),
      ...(await sourcesIn("apps/examples/src")),
    ];
    let compiled = 0;
    const bailouts = new Map<string, string>();
    for (const file of files) {
      for (const event of await compile(file)) {
        if (event.kind === "CompileSuccess") compiled += 1;
        else if (event.kind !== "Timing") {
          const why = event.reason ?? event.detail?.reason ?? event.detail?.options?.reason;
          bailouts.set(relative(repo, file).replaceAll("\\", "/"), why ?? event.kind);
        }
      }
    }
    // The reasons are in the failure message of a file that is new here.
    const found = [...bailouts.keys()].sort();
    expect(found, JSON.stringify(Object.fromEntries(bailouts), null, 2)).toEqual(KNOWN_BAILOUTS);
    // Guards the guard: a list that stopped matching would pass with nothing compiled.
    expect(compiled).toBeGreaterThan(40);
  }, 60_000);
});
