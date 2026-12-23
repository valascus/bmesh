/**
 * What an export of a selection would write, for the soak: the request of `exportData` and the server
 * payload in both dialects, evaluated over the rows of the server by code of its own.
 */
import { createServerAdapter } from "../../../adapter-server/src/create-server-adapter";
import type { ExportRequest } from "../adapter/export-request";
import type { Item, Server } from "../fetch/soak.harness";
import type { GridApi } from "../grid/grid-api";
import { Sel } from "./sel";

type Wire = readonly unknown[];
/** A DevExtreme filter, as a server reads it. */
const matches = (filter: unknown, row: Item): boolean => {
  if (typeof filter === "boolean") return filter;
  const list = filter as Wire;
  if (list.length === 0) return true;
  if (list[0] === "!") return !matches(list[1], row);
  if (typeof list[0] === "string") {
    const [field, op, value] = list as readonly [string, string, unknown];
    const own = row[field as keyof Item] ?? null;
    if (op === "=") return own === value;
    if (op === "<>") return own !== value;
    if (own === null || value === null) return false;
    const [a, b] = [own as number, value as number];
    if (op === ">") return a > b;
    if (op === ">=") return a >= b;
    if (op === "<") return a < b;
    if (op === "<=") return a <= b;
    throw new Error(`Unexpected operator ${op}`);
  }
  let result = matches(list[0], row);
  for (let i = 1; i < list.length; i += 2) {
    const next = matches(list[i + 1], row);
    result = list[i] === "or" ? result || next : result && next;
  }
  return result;
};

/** The rows of an export request, by the contract of `ExportRequest`. */
export const exportedRows = (server: Server, request: ExportRequest<Item>): readonly Item[] => {
  const { selection, selectionFilter, filter } = request;
  if (selectionFilter) {
    return selectionFilter.kind === "false" ? [] : server.view({ filter: selectionFilter.expr });
  }
  const rows = server.view(filter ? { filter } : {});
  if (selection?.kind === "explicit")
    return rows.filter((row) => selection.rowIds.includes(row.id));
  if (selection) return rows.filter((row) => !selection.excludedRowIds.includes(row.id));
  return rows;
};

const adapters = (["server-mongo", "server-ef"] as const).map((dialect) =>
  createServerAdapter<Item>({
    dialect,
    endpoints: { flat: "/flat", itemsFlat: "/items", grouped: "/grouped", export: "/export" },
    columns: (["region", "account", "desk", "n", "v"] as const).map((id) => ({
      id,
      field: id,
      type: id === "n" || id === "v" ? "number" : "string",
    })),
    getContext: () => ({ entityId: "e1", timeZone: "UTC" }),
    transport: () => Promise.reject(new Error("no request")),
  } as never),
);

/** Compares the outputs of a grid at rest with `want`, the rows that are selected; `view`: those shown. */
export const outputProblems = async (
  grid: GridApi<Item>,
  server: Server,
  want: readonly Item[],
  view: readonly Item[],
): Promise<string[]> => {
  const out: string[] = [];
  const compare = (name: string, got: readonly Item[], wanted: readonly Item[]): void => {
    const [a, b] = [got, wanted].map((rows) => rows.map((row) => row.id).sort());
    if (a!.join() !== b!.join())
      out.push(`${name} has ${a!.length} rows, ${b!.length} are selected`);
  };
  const selection = grid.getSelection();
  const isNothing = Sel.toFilter(selection).kind === "false";
  const file = await grid.exportData({ format: "csv", scope: "selection" });
  if (isNothing) {
    // Refused, here and for server: "no filter" would be every row.
    const payloads = adapters.map((adapter) =>
      adapter.buildExportPayload(grid, { format: "csv", selection } as never),
    );
    if ([file, ...payloads].some(({ ok }) => ok)) out.push("an export of nothing is not refused");
    if (want.length > 0) out.push(`nothing is selected, and ${want.length} rows are`);
    return out;
  }
  if (!file.ok) out.push(`export: ${file.error.message}`);
  else {
    const ids = new Set(String(file.value.content).split(","));
    compare(
      "export",
      server.rows.filter((row) => ids.has(row.id)),
      want,
    );
  }
  const inView = new Set(view);
  for (const adapter of adapters) {
    const payload = adapter.buildExportPayload(grid, { format: "csv", selection } as never);
    if (!payload.ok) {
      out.push(`Server: ${payload.error.message}`);
      continue;
    }
    const { filter } = payload.value as { readonly filter?: unknown };
    // The filter of the grid and the selection, by plan (R-SRV-09); rows ticked besides a select-all
    // or groups are in the file in any case (T-SL-80).
    const besides = selection.base === "all" || selection.rules.size > 0;
    compare(
      "Server payload",
      server.rows.filter((row) => matches(filter ?? [], row)),
      want.filter((row) => inView.has(row) || (besides && selection.include.has(row.id))),
    );
  }
  return out;
};
