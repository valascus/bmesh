import { isFieldBackedColumn, type ColumnDef } from "../columns/column-def";
import type { AdapterResult } from "../adapter/errors";
import { invalid, ok } from "../adapter/errors";
import type { ColumnOverlay, NormalizedColumn } from "./column-overlay";

export interface NormalizeColumnsOptions<TRow> {
  schema: readonly ColumnDef<TRow>[];
  overlays: readonly ColumnOverlay<TRow>[];
}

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
    if (schemaIds.has(ov.id)) {
      // Overlay matches a schema column.
      if ((ov as { field?: unknown }).field !== undefined) {
        return invalid(`Overlay "${ov.id}" cannot redeclare field; field belongs to schema.`);
      }
      if (ov.type !== undefined) {
        return invalid(`Overlay "${ov.id}" cannot override schema type.`);
      }
      if ((ov as { filterOperators?: unknown }).filterOperators !== undefined) {
        return invalid(`Overlay "${ov.id}" cannot override schema filterOperators.`);
      }
    } else {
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
