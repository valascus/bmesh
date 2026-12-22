/** The message for a number of selected rows: only an exact one is stated as a fact (INV-7). */
export const countMessage = (
  precision: "exact" | "approximate" | "none",
): "bmesh.bulk.count" | "bmesh.bulk.countApproximate" | "grid.selectedRowsUnknown" =>
  precision === "exact"
    ? "bmesh.bulk.count"
    : precision === "approximate"
      ? "bmesh.bulk.countApproximate"
      : "grid.selectedRowsUnknown";
