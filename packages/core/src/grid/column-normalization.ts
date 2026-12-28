import { isFieldBackedColumn, type ColumnDef } from "../columns/column-def";
import type { AdapterResult } from "../adapter/errors";
import { invalid, ok } from "../adapter/errors";
import type { ColumnOverlay, NormalizedColumn } from "./column-overlay";
import { deepValueEquals } from "./state-codec";

export interface NormalizeColumnsOptions<TRow> {
  schema: readonly ColumnDef<TRow>[];
  overlays: readonly ColumnOverlay<TRow>[];
}

/** What an overlay may only say again: another one would ask the adapter for what the column cannot do. */
const REFUSED = ["field", "type", "filterOperators"] as const;
type Facts = { readonly [K in (typeof REFUSED)[number]]?: unknown };

/** @internal For the checks of `columnErrors` in `@bmesh/editing`. */
export const normalizeColumns = <TRow>(
  options: NormalizeColumnsOptions<TRow>,
): AdapterResult<readonly NormalizedColumn<TRow>[]> => {
  const { schema, overlays } = options;

  // 1. Reject duplicate ids in schema.
  const schemaIds = new Set<string>();
  for (const col of schema) {
    if (schemaIds.has(col.id)) {
      return invalid(`Duplicate schema column id: ${col.id}`);
    }
    schemaIds.add(col.id);
  }

  // 2. Reject duplicate ids in overlays.
  const overlayById = new Map<string, ColumnOverlay<TRow>>();
  for (const ov of overlays) {
    if (overlayById.has(ov.id)) {
      return invalid(`Duplicate overlay column id: ${ov.id}`);
    }
    overlayById.set(ov.id, ov);
  }

  const viewOnly: NormalizedColumn<TRow>[] = [];
  const schemaNormalized: NormalizedColumn<TRow>[] = [];

  // 3. Classify overlays.
  for (const ov of overlays) {
    // Those of a schema column are looked at below, beside it.
    if (!schemaIds.has(ov.id)) {
      // View-only entry.
      if (ov.type !== "actions" && ov.type !== "custom" && ov.type !== "selection") {
        return invalid(`View-only column "${ov.id}" must declare type: "actions" or "custom".`);
      }
      if ((ov as { field?: unknown }).field !== undefined) {
        return invalid(`View-only column "${ov.id}" cannot reference a field.`);
      }
      if (ov.type === "actions" && !ov.actions) {
        return invalid(`View-only actions column "${ov.id}" must declare an actions array.`);
      }
      if (ov.type === "custom" && !ov.valueGetter) {
        return invalid(`View-only custom column "${ov.id}" must declare a valueGetter.`);
      }
      viewOnly.push({
        kind: "view-only",
        id: ov.id,
        overlay: ov,
        copyable: ov.type === "custom",
      });
    }
  }

  // 4. Build schema column list with optional overlays attached.
  for (const col of schema) {
    const ov = overlayById.get(col.id);
    // One list for both holds a computed column as the adapter has it: the app may have given it another
    // expression since.
    const said = (col.source && ov && "source" in ov ? {} : (ov ?? {})) as Facts;
    const other = REFUSED.find(
      (fact) => said[fact] !== undefined && !deepValueEquals(said[fact], (col as Facts)[fact]),
    );
    if (other) return invalid(`Column "${col.id}" has another "${other}" in the adapter.`);
    schemaNormalized.push({
      kind: "schema",
      id: col.id,
      column: col,
      ...(ov && { overlay: ov }),
      copyable: isFieldBackedColumn(col),
    });
  }

  return ok([...schemaNormalized, ...viewOnly]);
};
