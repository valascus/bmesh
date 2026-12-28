import { isFieldBackedColumn, type ColumnDef } from "../columns/column-def";
import { groupKeyId } from "../grouping/group-rows";

/** One level of an id, `<field>:<key id>`: a `|` inside a text does not end it. */
const PART = /((?:"(?:[^"\\]|\\.)*"|[^|"])+)(?:\||$)/gy;

/** The value that a key id says; it throws for a symbol, which no id of another session can say. */
const valueOf = (keyId: string): unknown => {
  const [, type, text = ""] = /^(\w+):?(.*)$/s.exec(keyId)!;
  if (type === "undefined") return undefined;
  if (type === "bigint") return BigInt(text);
  if (type === "date") return new Date(text);
  return text === "NaN" ? Number.NaN : (JSON.parse(text) as unknown);
};

/**
 * The id of a group of rows in memory as it is written now. Until 2026-12-28 it had the value of the first
 * row, now it has the key: an app may have saved such an id, or have it in its code. An id that is not one
 * of them comes back as it is.
 */
export const readGroupId = <TRow>(
  id: string,
  columns: readonly ColumnDef<TRow>[],
  keyOf: (field: string, value: unknown) => unknown,
): string => {
  if (!id.startsWith("group:")) return id;
  try {
    const parts = [...id.slice("group:".length).matchAll(PART)].map(([, part]) => {
      const { field } = columns.find(
        (column) => isFieldBackedColumn(column) && part!.startsWith(`${column.field}:`),
      ) as { readonly field: string };
      return `${field}:${groupKeyId(keyOf(field, valueOf(part!.slice(field.length + 1))))}`;
    });
    return `group:${parts.join("|")}`;
  } catch {
    return id;
  }
};
