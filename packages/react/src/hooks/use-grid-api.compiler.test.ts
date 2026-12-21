// @vitest-environment node

import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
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
}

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
