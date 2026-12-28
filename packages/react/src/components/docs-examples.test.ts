// @vitest-environment node
/** The examples of these docs pages and READMEs are what an app copies: they compile as written. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "@typescript/typescript6";
import { expect, it } from "vitest";

const root = fileURLToPath(new URL("../../../../", import.meta.url));

const DOCS = "apps/docs/src/content/docs";
const PAGES = [
  "README.md",
  "packages/core/README.md",
  "packages/react/README.md",
  "packages/adapter-kit/README.md",
  "packages/base-ui/README.md",
  `${DOCS}/getting-started.md`,
  `${DOCS}/server-data.md`,
  `${DOCS}/select-and-total.md`,
  `${DOCS}/edit-a-cell.md`,
  `${DOCS}/everything-together.md`,
  `${DOCS}/actions-context-menu.md`,
  `${DOCS}/adapters.md`,
  `${DOCS}/columns.md`,
  `${DOCS}/composition.md`,
  `${DOCS}/conditional-formatting.md`,
  `${DOCS}/data-grid.md`,
  `${DOCS}/export-print.md`,
  `${DOCS}/finance.md`,
  `${DOCS}/i18n.md`,
  `${DOCS}/interaction.md`,
  `${DOCS}/internal.md`,
  `${DOCS}/lifecycle.md`,
  `${DOCS}/select-all.md`,
  `${DOCS}/state-url-sync.md`,
];

/** Not examples to copy as a whole: the body of a component with its `return`, and an outline with `…`. */
const FRAGMENTS = ["return stale ?", "<div ref={place} />", "=> …} />"];

/**
 * What the pages leave to the reader. These are globals, so that an example that declares one of
 * the names itself takes its own.
 */
const GIVEN = `
type Core = typeof import("@bmesh/core");
interface Row {
  id: string;
  status: string;
  amount: number;
  reference: string;
}
type Order = Row;
type Item = Row;
declare const adapter: import("@bmesh/core").Adapter<Row>;
declare const inner: import("@bmesh/core").Adapter<Row>;
declare const api: import("@bmesh/core").GridApi<Row> & {
  children(request: object): Promise<unknown>;
};
declare const columns: import("@bmesh/core").ColumnDef<Row>[];
declare const capabilities: import("@bmesh/core").AdapterCapabilities;
declare const filter: import("@bmesh/core").FilterExpr<Row>;
declare const signal: AbortSignal;
declare const ready: boolean;
declare const i18next: import("@bmesh/i18n-i18next").I18nextLike;
declare const getRowId: (row: Row) => string;
declare const openRow: (row: Row) => void;
declare const splitRow: (row: Row) => void;
declare const deleteRow: (row: Row) => void;
declare const sendSelected: (selection: import("@bmesh/core").Selection<Row>) => void;
declare const closeOnServer: (selection: import("@bmesh/core").Selection<Row>) => Promise<void>;
declare const readToken: () => string;
declare const toast: (outcome: unknown, cells: unknown) => void;
declare const setProgress: (exported: number, total: number | undefined) => void;
declare const showError: (error: unknown) => void;
declare const showQueued: (jobId: string | undefined) => void;
declare const warn: (cells: unknown) => void;
declare const showPanel: (rowId: unknown) => void;
declare const openDetails: (rowId: unknown) => void;
declare const Details: (props: { row: unknown }) => null;
declare const paintRow: (state: unknown) => void;
declare const nextAdapter: import("@bmesh/core").Adapter<Row>;
declare const tenantId: string;
declare function fetchPage(
  query: import("@bmesh/core").Query<Row>,
  options: { signal: AbortSignal | undefined; etag: string | undefined },
): Promise<
  import("@bmesh/core").AdapterResult<{
    response: import("@bmesh/core").GetRowsResponse<Row>;
    version: string;
  }>
>;
declare function fetchOrders(
  query: import("@bmesh/core").Query<Row>,
  signal: AbortSignal,
): Promise<{ rows: Row[]; total: number }>;
/** The part of TanStack Query that its recipe uses, so that the docs need no dependency on it. */
declare module "@tanstack/react-query" {
  export interface QueryClient {
    fetchQuery<T>(options: {
      queryKey: readonly unknown[];
      queryFn: (context: { signal: AbortSignal }) => Promise<T>;
      staleTime?: number;
      retry?: boolean;
      networkMode?: "always";
    }): Promise<T>;
    cancelQueries(filters: { queryKey: readonly unknown[]; exact?: boolean }): Promise<void>;
    setQueryDefaults(
      queryKey: readonly unknown[],
      options: { gcTime?: number; queryFn?: () => unknown },
    ): void;
    setQueryData(queryKey: readonly unknown[], data: unknown): unknown;
    getQueryCache(): {
      subscribe(
        listener: (
          event: { query: { queryKey: readonly unknown[] } } & (
            | { type: "added" | "removed" }
            | { type: "updated"; action: { type: string } }
          ),
        ) => void,
      ): () => void;
    };
  }
}
declare function fetchPage(
  range: unknown,
  sort: unknown,
  signal: AbortSignal | undefined,
): Promise<{ rows: Row[]; total: number }>;
`;

const examples = (): Map<string, string> => {
  const found = new Map<string, string>();
  for (const page of PAGES) {
    const blocks = [...readFileSync(`${root}${page}`, "utf8").matchAll(/```tsx?\n([\s\S]*?)```/g)];
    expect(blocks.length, page).toBeGreaterThan(0);
    blocks.forEach(([, code], index) => {
      if (FRAGMENTS.some((fragment) => code!.includes(fragment))) return;
      // `export {}`: every example is a module of its own, also one without an import.
      const name = `${page.replace(/\W/g, "-")}-${index + 1}.example.tsx`;
      found.set(`${root}packages/react/src/components/${name}`, `${code!}\nexport {};\n`);
    });
  }
  return found;
};

it("the examples of the docs compile", { timeout: 60_000 }, () => {
  const files = examples();
  // What the `main.tsx` of Getting started imports: the file of the first grid.
  files.set(
    `${root}packages/react/src/components/Payments.tsx`,
    "export declare const Payments: () => null;\n",
  );
  const given = `${root}packages/react/src/components/docs-examples.given.d.ts`;
  files.set(given, GIVEN);
  const { config } = ts.readConfigFile(`${root}tsconfig.typecheck.json`, ts.sys.readFile);
  const { options } = ts.parseJsonConfigFileContent({ ...config, include: [] }, ts.sys, root);
  // The declaration file of the givens is checked too.
  const checked = { ...options, skipLibCheck: false };
  const host = ts.createCompilerHost(checked);
  const { getSourceFile, fileExists } = host;
  host.fileExists = (name) => files.has(name) || fileExists(name);
  host.getSourceFile = (name, version, ...rest) =>
    files.has(name)
      ? ts.createSourceFile(name, files.get(name)!, version)
      : getSourceFile(name, version, ...rest);
  const program = ts.createProgram([...files.keys()], checked, host);
  const errors = [...files.keys()].flatMap((name) => {
    const source = program.getSourceFile(name)!;
    return [
      ...program.getSyntacticDiagnostics(source),
      ...program.getSemanticDiagnostics(source),
    ].map(
      ({ messageText }) =>
        `${name.slice(name.lastIndexOf("/") + 1)}: ${ts.flattenDiagnosticMessageText(messageText, "\n")}`,
    );
  });
  expect(errors).toEqual([]);
});
