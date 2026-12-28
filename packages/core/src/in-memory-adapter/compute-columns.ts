import type { ComputedColumnRequest, Query } from "../adapter/query";
import type { ColumnDef } from "../columns/column-def";
import { computedColumnDef } from "../query/computed-column-def";
import { createColumnValuesModel, type ColumnValuesModel } from "../values/column-values-model";

declare const process: { readonly env: Record<string, string | undefined> };

/** The rows and columns a query reads. */
export interface RowSource<TRow> {
  readonly rows: readonly TRow[];
  readonly columns: readonly ColumnDef<TRow>[];
  readonly values: ColumnValuesModel<TRow>;
}

/** Evaluates `Query.computedColumns` for the in-memory adapter; made by `computeColumns()`. */
export interface ColumnComputer<TRow> {
  /**
   * `own` with the requested columns, and without the computed columns that were not requested: the
   * same object for the same rows and requests.
   */
  source(own: RowSource<TRow>, requests: readonly ComputedColumnRequest[]): RowSource<TRow>;
  /**
   * The query whose rows a live change is told with. Grids that share the adapter each get the
   * columns they asked for; `undefined` when they define one column differently, so that no one
   * change fits them all.
   */
  live(own: ColumnValuesModel<TRow>, last: Query<TRow>, shared: boolean): Query<TRow> | undefined;
}

/** A copy of a row with more values; a class instance keeps its getters. */
const extend = <TRow>(row: TRow, values: object): TRow => {
  const prototype = Object.getPrototypeOf(row) as object | null;
  return prototype === Object.prototype
    ? { ...row, ...values }
    : (Object.assign(Object.create(prototype) as object, row, values) as TRow);
};

/** Two grids on one adapter, each with its own columns, keep their rows. */
const SOURCES_KEPT = 2;

/**
 * Lets the in-memory adapter answer computed columns: `evaluate` returns the value of one column for
 * one row, and depends on nothing else. The rows of an answer carry it under the column's field (default: the
 * id), and filters, sorting, search, totals and export use it. Return money as a decimal string
 * (INV-10; see `parseDecimal`) and a date as the rows have it. A column with a `valueGetter` of its
 * own is not evaluated. A cell for which it throws has no value (`null`); the first is reported in
 * development.
 */
export const computeColumns = <TRow>(
  evaluate: (column: ComputedColumnRequest, row: TRow) => unknown,
): ColumnComputer<TRow> => {
  const cache = new WeakMap<
    readonly TRow[],
    readonly { readonly key: string; readonly source: RowSource<TRow> }[]
  >();
  /** Per adapter, what its grids asked for since the last conflict; `null` marks a conflict. */
  const asked = new WeakMap<ColumnValuesModel<TRow>, Map<string, ComputedColumnRequest | null>>();
  let reported = false;
  const valueOf = (request: ComputedColumnRequest, row: TRow): unknown => {
    try {
      return evaluate(request, row);
    } catch (error) {
      try {
        if (process.env.NODE_ENV !== "production" && !reported) {
          reported = true;
          console.warn(`[bmesh] computeColumns: "${request.id}" failed for a row.`, error);
        }
      } catch {
        // Neither a bundler nor Node: nothing to say.
      }
      return null;
    }
  };

  return {
    source(own, all) {
      const seen = asked.get(own.values) ?? new Map<string, ComputedColumnRequest | null>();
      asked.set(own.values, seen);
      const defs = new Map<string, ReturnType<typeof computedColumnDef<TRow>>>();
      const requests = all.filter((request) => {
        const { id, expression, dataType, timeZone } = request;
        const before = seen.get(id);
        const same =
          before?.expression === expression &&
          before.dataType === dataType &&
          before.timeZone === timeZone;
        seen.set(id, before === undefined || same ? request : null);
        const column = own.values.get(id)?.column;
        if (column?.valueGetter && column.source?.expression === expression) return false;
        defs.set(id, computedColumnDef(request, column));
        return true;
      });
      const isMissing = (column: ColumnDef<TRow>): boolean =>
        !!column.source && !column.valueGetter && !defs.has(column.id);
      if (requests.length === 0 && !own.columns.some(isMissing)) return own;

      const key = JSON.stringify(requests);
      const kept = cache.get(own.rows) ?? [];
      const cached = kept.find((entry) => entry.key === key);
      if (cached) return cached.source;
      const names = requests.map(({ id }) => defs.get(id)!.field ?? id);
      const columns = own.columns
        .filter((column) => !isMissing(column))
        .map((column) => {
          const def = defs.get(column.id);
          defs.delete(column.id);
          return def ?? column;
        });
      columns.push(...defs.values());
      const rows = own.rows.map((row) =>
        extend(row, Object.fromEntries(requests.map((r, i) => [names[i], valueOf(r, row)]))),
      );
      const source = { rows, columns, values: createColumnValuesModel(columns) };
      cache.set(own.rows, [{ key, source }, ...kept].slice(0, SOURCES_KEPT));
      return source;
    },
    live(own, last, shared) {
      const seen = asked.get(own);
      if (!shared || !seen) return last;
      const computedColumns = [...seen.values()];
      if (computedColumns.every((request) => request !== null)) return { ...last, computedColumns };
      // Every grid reads again, and with that says anew what it asks for.
      seen.clear();
      return undefined;
    },
  };
};
