import type { ComputedColumnRequest } from "../adapter/query";
import type { ColumnDef } from "../columns/column-def";

/**
 * The schema column of a computed column (master plan D-17). Its value is on the row, under its id,
 * as the adapter returned it; `own` is the adapter's column whose definition is replaced.
 */
export const computedColumnDef = <TRow>(
  { id, expression, dataType, header }: ComputedColumnRequest & { readonly header?: string },
  own?: ColumnDef<TRow>,
): ColumnDef<TRow> =>
  ({
    ...(own ?? { id, field: id, header: id, ...(dataType === "enum" ? { values: [] } : {}) }),
    type: dataType,
    ...(header === undefined ? {} : { header }),
    source: { kind: "computed", expression },
  }) as unknown as ColumnDef<TRow>;
