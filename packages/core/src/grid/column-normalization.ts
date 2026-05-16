import { isFieldBackedColumn, type ColumnDef } from "../columns/column-def";
import type { AdapterResult } from "../adapter/errors";
import { err, gridError, ok } from "../adapter/errors";
import type { ColumnOverlay, NormalizedColumn } from "./column-overlay";

export interface NormalizeColumnsOptions<TRow> {
  schema: readonly ColumnDef<TRow>[];
  overlays: readonly ColumnOverlay<TRow>[];
  stateRefs?: {
    sortIds: readonly string[];
    filterIds: readonly string[];
    groupIds: readonly string[];
    aggIds: readonly string[];
  };
}

export const normalizeColumns = <TRow>(
  options: NormalizeColumnsOptions<TRow>,
): AdapterResult<readonly NormalizedColumn<TRow>[]> => {
  const { schema, overlays, stateRefs } = options;

  // 1. Reject duplicate ids in schema.
  const schemaIds = new Set<string>();
  for (const col of schema) {
    if (schemaIds.has(col.id)) {
      return err(gridError("validation", `Duplicate schema column id: ${col.id}`));
    }
    schemaIds.add(col.id);
  }

  // 2. Reject duplicate ids in overlays.
  const overlayIds = new Set<string>();
  for (const ov of overlays) {
    if (overlayIds.has(ov.id)) {
      return err(gridError("validation", `Duplicate overlay column id: ${ov.id}`));
    }
    overlayIds.add(ov.id);
  }

  const overlayById = new Map<string, ColumnOverlay<TRow>>();
  for (const ov of overlays) overlayById.set(ov.id, ov);

  const viewOnly: NormalizedColumn<TRow>[] = [];
  const schemaNormalized: NormalizedColumn<TRow>[] = [];
  const viewOnlyIds = new Set<string>();

  // 3. Classify overlays.
  for (const ov of overlays) {
    if (schemaIds.has(ov.id)) {
      // Overlay matches a schema column.
      if ((ov as { field?: unknown }).field !== undefined) {
        return err(
          gridError(
            "validation",
            `Overlay "${ov.id}" cannot redeclare field; field belongs to schema.`,
          ),
        );
      }
      if (ov.type !== undefined) {
        return err(gridError("validation", `Overlay "${ov.id}" cannot override schema type.`));
      }
      if ((ov as { filterOperators?: unknown }).filterOperators !== undefined) {
        return err(
          gridError("validation", `Overlay "${ov.id}" cannot override schema filterOperators.`),
        );
      }
    } else {
      // View-only entry.
      if (ov.type !== "actions" && ov.type !== "custom") {
        return err(
          gridError(
            "validation",
            `View-only column "${ov.id}" must declare type: "actions" or "custom".`,
          ),
        );
      }
      if ((ov as { field?: unknown }).field !== undefined) {
        return err(
          gridError("validation", `View-only column "${ov.id}" cannot reference a field.`),
        );
      }
      if (ov.type === "actions" && !ov.actions) {
        return err(
          gridError(
            "validation",
            `View-only actions column "${ov.id}" must declare an actions array.`,
          ),
        );
      }
      if (ov.type === "custom" && !ov.valueGetter) {
        return err(
          gridError("validation", `View-only custom column "${ov.id}" must declare a valueGetter.`),
        );
      }
      viewOnly.push({
        kind: "view-only",
        id: ov.id,
        overlay: ov,
        copyable: ov.type === "custom" && ov.valueGetter !== undefined,
      });
      viewOnlyIds.add(ov.id);
    }
  }

  // 4. Build schema column list with optional overlays attached.
  for (const col of schema) {
    const ov = overlayById.get(col.id);
    schemaNormalized.push(
      ov
        ? {
            kind: "schema",
            id: col.id,
            column: col,
            overlay: ov,
            copyable: isFieldBackedColumn(col),
          }
        : { kind: "schema", id: col.id, column: col, copyable: isFieldBackedColumn(col) },
    );
  }

  // 5. State reference validation: view-only columns cannot be referenced by query semantics.
  if (stateRefs) {
    const referenced = [
      ...stateRefs.sortIds,
      ...stateRefs.filterIds,
      ...stateRefs.groupIds,
      ...stateRefs.aggIds,
    ];
    for (const id of referenced) {
      if (viewOnlyIds.has(id)) {
        return err(
          gridError(
            "validation",
            `Saved state references view-only column "${id}" in a query position.`,
          ),
        );
      }
    }
  }

  return ok([...schemaNormalized, ...viewOnly]);
};
