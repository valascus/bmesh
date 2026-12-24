// @vitest-environment node
/** The example of "Locked rows" in the docs is what an app copies: it compiles as it is written. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "@typescript/typescript6";
import { expect, it } from "vitest";

const root = fileURLToPath(new URL("../../../../", import.meta.url));

/** What the page leaves to the reader: the row, the adapter and the two acts. */
const GIVEN = `
import type { Adapter } from "@bmesh/core";
interface Row { id: string; status: string }
declare const adapter: Adapter<Row>;
declare const getRowId: (row: Row) => string;
declare const openRow: (row: Row) => void;
declare const splitRow: (row: Row) => void;
`;

it("the docs example of locked rows compiles", { timeout: 60_000 }, () => {
  const page = readFileSync(`${root}apps/docs/src/content/docs/actions-context-menu.md`, "utf8");
  const example = /## Locked rows[\s\S]*?```tsx\n([\s\S]*?)```/.exec(page)![1]!;
  const file = `${root}packages/react/src/components/locked-rows-docs.example.tsx`;
  const { config } = ts.readConfigFile(`${root}tsconfig.typecheck.json`, ts.sys.readFile);
  const { options } = ts.parseJsonConfigFileContent({ ...config, include: [] }, ts.sys, root);
  const host = ts.createCompilerHost(options);
  const { getSourceFile, fileExists } = host;
  host.fileExists = (name) => name === file || fileExists(name);
  host.getSourceFile = (name, version, ...rest) =>
    name === file
      ? ts.createSourceFile(name, GIVEN + example, version)
      : getSourceFile(name, version, ...rest);
  const program = ts.createProgram([file], options, host);
  const source = program.getSourceFile(file)!;
  const found = program.getSemanticDiagnostics(source);
  expect(
    found.map(({ messageText }) => ts.flattenDiagnosticMessageText(messageText, "\n")),
  ).toEqual([]);
});
