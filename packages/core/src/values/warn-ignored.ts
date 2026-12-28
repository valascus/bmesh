import { differingFacts } from "../columns/column-facts";
import { isFieldBackedColumn } from "../columns/column-def";
import type { NormalizedColumn } from "../grid/column-overlay";

/**
 * In development: says once per column what of it does nothing. The adapter decides the facts of a
 * column, and a `field` goes before a `valueGetter`.
 */
export const warnIgnored = <TRow>(
  columns: readonly NormalizedColumn<TRow>[],
  said: Set<string>,
): void => {
  for (const normalized of columns) {
    if (normalized.kind !== "schema") continue;
    const { id, column, overlay = { id } } = normalized;
    // The app gave a computed column of its list another expression: the list is the older one.
    if (column.source && "source" in overlay) continue;
    const isIgnored = isFieldBackedColumn(column)
      ? (column.valueGetter ?? overlay.valueGetter)
      : !column.valueGetter && overlay.valueGetter;
    for (const fact of [
      ...differingFacts(overlay, column),
      ...(isIgnored ? ["valueGetter"] : []),
    ]) {
      const text = `[bmesh] "${fact}" of column "${id}" is ignored: ${
        fact === "valueGetter"
          ? "the value is read as the adapter's definition says, a `field` first. Use `formatValue` or `renderCell` to show something else."
          : "the definition of the adapter says something else, and that counts."
      }`;
      if (said.has(text)) continue;
      said.add(text);
      console.warn(text);
    }
  }
};
