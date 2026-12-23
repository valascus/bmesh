/** The in-memory server of the page: the adapter, the Close action and a log of what was asked. */
import { InMemoryAdapter, type ColumnDef, type Query } from "@bmesh/core";
import { closeRows, type Account } from "./fixture";

export const getRowId = (row: Account): string => row.id;

export interface CloseLog {
  /** Every `getRows` of the grid. */
  readonly queries: Query<Account>[];
  /** The ids of every Close. */
  readonly closed: (readonly string[])[];
}

export const makeCloseServer = (columns: readonly ColumnDef<Account>[]) => {
  let rows = closeRows;
  const adapter = new InMemoryAdapter<Account>({
    rows,
    columns,
    getRowId,
    // One level of groups, as in the prototype.
    capabilities: { grouping: { enabled: true, maxDepth: 1 } },
  });
  const log: CloseLog = { queries: [], closed: [] };
  const getRows = adapter.getRows.bind(adapter);
  adapter.getRows = (query, ctx) => {
    log.queries.push(query);
    return getRows(query, ctx);
  };
  return {
    adapter,
    log,
    async close(ids: readonly string[]): Promise<void> {
      await new Promise((resolve) => setTimeout(resolve, 300));
      log.closed.push(ids);
      const chosen = new Set(ids);
      rows = rows.map((row) => (chosen.has(row.id) ? { ...row, status: "closed" } : row));
      adapter.setData(rows);
    },
  };
};
