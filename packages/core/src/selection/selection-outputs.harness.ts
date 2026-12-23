/**
 * What an export of a selection would write, for the soak: the request of `exportData`, evaluated over the
 * rows of the server by code of its own.
 */
import type { ExportRequest } from "../adapter/export-request";
import type { Item, Server } from "../fetch/soak.harness";
import type { GridApi } from "../grid/grid-api";
import { Sel } from "./sel";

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

/** Compares the outputs of a grid at rest with `want`, the rows that are selected. */
export const outputProblems = async (
  grid: GridApi<Item>,
  server: Server,
  want: readonly Item[],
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
    // Refused: "no filter" would be every row.
    if (file.ok) out.push("an export of nothing is not refused");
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
  return out;
};
