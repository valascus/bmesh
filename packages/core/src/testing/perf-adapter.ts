import type { Adapter, GetRowsResult } from "../adapter/adapter";
import { defaultInMemoryCapabilities } from "../adapter/capabilities";
import { ok } from "../adapter/errors";
import type { FilterExpr, Query } from "../adapter/query";
import type { ColumnDef } from "../columns/column-def";
import type { GroupRow } from "../grouping/group-rows";
import type { Patch, PatchObserver } from "../live/patch";
import {
  EXTRA_COLUMN_IDS,
  STATUS_VALUES,
  accountKey,
  makeGroupRow,
  makeRow,
  sourceIndexAt,
  viewLength,
  zeroLatency,
  type PerfRow,
} from "./perf-synthetic";

export const perfColumns: readonly ColumnDef<PerfRow>[] = [
  { id: "id", field: "id", type: "string", header: "Id", width: 90 },
  { id: "account", field: "account", type: "string", header: "Account", width: 110 },
  { id: "amount", field: "amount", type: "number", header: "Amount", width: 110 },
  { id: "qty", field: "qty", type: "number", header: "Qty", width: 80 },
  {
    id: "status",
    field: "status",
    type: "enum",
    header: "Status",
    values: STATUS_VALUES,
    width: 90,
  },
  ...EXTRA_COLUMN_IDS.map(
    (id, c): ColumnDef<PerfRow> =>
      c % 2 === 0
        ? { id, field: id, type: "string", header: id.toUpperCase(), width: 100 }
        : { id, field: id, type: "number", header: id.toUpperCase(), width: 100 },
  ),
];

export const perfGetRowId = (row: PerfRow): string => row.id;

export interface SyntheticAdapterOptions {
  rowCount: number;
  /** Grouped mode: `groups` top-level groups on `account`, each with `rowsPerGroup` leaf rows. */
  grouped?: { groups: number; rowsPerGroup: number };
}

export interface SyntheticAdapter extends Adapter<PerfRow> {
  /** Number of getRows calls (all reasons). */
  readonly calls: number;
  /** Push live patches to the subscribed grid. */
  emit(patches: readonly Patch<PerfRow>[]): void;
}

const findAccountPredicate = (filter: FilterExpr<PerfRow> | undefined): string | undefined => {
  if (!filter) return undefined;
  if (filter.kind === "predicate") {
    return filter.predicate.field === "account" ? String(filter.predicate.value) : undefined;
  }
  if (filter.kind === "and" || filter.kind === "or") {
    for (const child of filter.children) {
      const found = findAccountPredicate(child);
      if (found !== undefined) return found;
    }
  }
  return undefined;
};

/** Zero-latency, index-generated adapter. Works for 1M+ rows without materialising them. */
export const createSyntheticAdapter = (options: SyntheticAdapterOptions): SyntheticAdapter => {
  let calls = 0;
  const observers = new Set<PatchObserver<PerfRow>>();
  const capabilities = defaultInMemoryCapabilities("offset");

  const getRows = (query: Query<PerfRow>): Promise<GetRowsResult<PerfRow>> => {
    calls += 1;
    const range =
      query.range.kind === "offset" ? query.range : { offset: 0, limit: query.range.limit };
    const grouped = options.grouped;
    if (grouped) {
      const scopedAccount = findAccountPredicate(query.filter);
      if (scopedAccount !== undefined && !query.groupBy?.length) {
        // Children of one group: leaf rows.
        const groupIndex = Number(scopedAccount.slice(4));
        const end = Math.min(grouped.rowsPerGroup, range.offset + range.limit);
        const rows: PerfRow[] = [];
        for (let i = range.offset; i < end; i += 1) {
          rows.push(makeGroupRow(groupIndex, i, grouped.rowsPerGroup));
        }
        return zeroLatency(ok({ kind: "flat", rows, totalCount: grouped.rowsPerGroup }));
      }
      if (query.groupBy?.length) {
        const end = Math.min(grouped.groups, range.offset + range.limit);
        const groups: GroupRow<PerfRow>[] = [];
        for (let g = range.offset; g < end; g += 1) {
          const key = accountKey(g);
          groups.push({
            kind: "group",
            id: `group:account:string:${JSON.stringify(key)}`,
            level: 0,
            field: "account",
            key,
            path: [{ field: "account", key }],
            rowCount: grouped.rowsPerGroup,
            aggregations: {},
          });
        }
        return zeroLatency(
          ok({
            kind: "grouped",
            groups,
            groupCount: grouped.groups,
            totalCount: grouped.groups * grouped.rowsPerGroup,
          }),
        );
      }
    }
    const filtered = query.filter !== undefined;
    const descending = query.sort?.[0]?.direction === "desc";
    const length = viewLength(options.rowCount, filtered);
    const end = Math.min(length, range.offset + range.limit);
    const rows: PerfRow[] = [];
    for (let k = range.offset; k < end; k += 1) {
      rows.push(makeRow(sourceIndexAt(k, options.rowCount, filtered, descending)));
    }
    return zeroLatency(ok({ kind: "flat", rows, totalCount: length }));
  };

  return {
    capabilities,
    columns: perfColumns,
    get calls() {
      return calls;
    },
    getRows,
    subscribe(observer) {
      observers.add(observer);
      return () => {
        observers.delete(observer);
      };
    },
    emit(patches) {
      for (const observer of observers) observer.onPatches?.(patches);
    },
  };
};
