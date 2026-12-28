import { isFieldBackedColumn, type ColumnDef } from "../columns/column-def";
import type { AdapterResult } from "../adapter/errors";
import { invalid, ok } from "../adapter/errors";
import type { ColumnOverlay, NormalizedColumn } from "./column-overlay";

export interface NormalizeColumnsOptions<TRow> {
  schema: readonly ColumnDef<TRow>[];
  overlays: readonly ColumnOverlay<TRow>[];
  stateRefs?:
    | {
        sortIds: readonly string[];
        filterIds: readonly string[];
        groupIds: readonly string[];
        aggIds: readonly string[];
      }
    | undefined;
}

/** @internal For the checks of `columnErrors` in `@bmesh/editing`. */
export const normalizeColumns = <TRow>(
  options: NormalizeColumnsOptions<TRow>,
): AdapterResult<readonly NormalizedColumn<TRow>[]> => {
  const { schema, overlays, stateRefs } = options;

  // 1. Reject duplicate ids in schema.
  const schemaById = new Map<string, ColumnDef<TRow>>();
  for (const col of schema) {
    if (schemaById.has(col.id)) {
      return invalid(`Duplicate schema column id: ${col.id}`);
    }
    schemaById.set(col.id, col);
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
  const viewOnlyIds = new Set<string>();

  // 3. Classify overlays.
  for (const ov of overlays) {
    if (schemaById.has(ov.id)) {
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
      const timeZone = ov.dateFormat?.timeZone;
      // The adapter filters and sorts by the day that the cell shows, and does not see the overlay.
      if (timeZone && timeZone !== (schemaById.get(ov.id) as { timeZone?: string }).timeZone) {
        return invalid(`Overlay "${ov.id}" cannot override schema timeZone.`);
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
      viewOnlyIds.add(ov.id);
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

  // 5. State reference validation: view-only columns cannot be referenced by query semantics.
  if (stateRefs) {
    for (const id of Object.values(stateRefs).flat()) {
      if (viewOnlyIds.has(id)) {
        return invalid(`Saved state references view-only column "${id}" in a query position.`);
      }
    }
  }

  return ok([...schemaNormalized, ...viewOnly]);
};
