/** Where a row is in a grouped view, for a selection and for a file: a grid without them has no need of it. */
import type { Adapter } from "../adapter/adapter";
import { encodePathKey, type PathKey } from "../group-tree/path-key";

type Keyed<TRow> = Pick<Adapter<TRow>, "normaliseGroupKey">;
type Fields = readonly { readonly field: string }[];

/** The key that a row has in the group of a field: what the path of its group says. */
export const groupKeyIn = <TRow>(adapter: Keyed<TRow>, row: TRow, field: string): unknown => {
  const value = (row as Record<string, unknown>)[field];
  return adapter.normaliseGroupKey ? adapter.normaliseGroupKey(field, value, row) : value;
};

/** The group that a row is in. */
export const pathOfRowIn = <TRow>(adapter: Keyed<TRow>, row: TRow, groupBy: Fields): PathKey =>
  encodePathKey(groupBy.map(({ field }) => ({ field, value: groupKeyIn(adapter, row, field) })));
