import type { ComputedColumnRequest } from "../adapter/query";
import type { ColumnDef } from "../columns/column-def";
import { computedColumnDef } from "../query/computed-column-def";
import { createColumnValuesModel, type ColumnValuesModel } from "../values/column-values-model";

/** The rows and columns a query reads. */
export interface RowSource<TRow> {
  readonly rows: readonly TRow[];
  readonly columns: readonly ColumnDef<TRow>[];
  readonly values: ColumnValuesModel<TRow>;
}

/** Evaluates `Query.computedColumns` for the in-memory adapter; made by `computeColumns()`. */
export interface ColumnComputer<TRow> {
  /** `own` with the requested columns added: the same object for the same rows and requests. */
  source(own: RowSource<TRow>, requests: readonly ComputedColumnRequest[]): RowSource<TRow>;
}

/**
 * Lets the in-memory adapter answer computed columns: `evaluate` returns the value of one column for
 * one row. The rows of an answer carry it under the column id, and filters, sorting, search, totals
 * and export use it. Return money as a decimal string (INV-10; see `parseDecimal`) and a date as the
 * rows have it. A column with a `valueGetter` of its own is not evaluated.
 */
export const computeColumns = <TRow>(
  evaluate: (column: ComputedColumnRequest, row: TRow) => unknown,
): ColumnComputer<TRow> => {
  const cache = new WeakMap<readonly TRow[], { key: string; source: RowSource<TRow> }>();
  return {
    source(own, all) {
      const requests = all.filter(({ id, expression }) => {
        const column = own.values.get(id)?.column;
        return !column?.valueGetter || column.source?.expression !== expression;
      });
      if (requests.length === 0) return own;
      const key = JSON.stringify(requests);
      const cached = cache.get(own.rows);
      if (cached?.key === key) return cached.source;
      const defs = new Map(
        requests.map((r) => [r.id, computedColumnDef(r, own.values.get(r.id)?.column)]),
      );
      const columns = own.columns.map((column) => {
        const def = defs.get(column.id);
        defs.delete(column.id);
        return def ?? column;
      });
      columns.push(...defs.values());
      const rows = own.rows.map((row) => ({
        ...row,
        ...Object.fromEntries(requests.map((request) => [request.id, evaluate(request, row)])),
      }));
      const source = { rows, columns, values: createColumnValuesModel(columns) };
      cache.set(own.rows, { key, source });
      return source;
    },
  };
};
