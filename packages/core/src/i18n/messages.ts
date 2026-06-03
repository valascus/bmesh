/** A CLDR plural variant record. Only `other` is required; missing categories fall back to `other`. */
export interface CldrVariantRecord {
  zero?: string;
  one?: string;
  two?: string;
  few?: string;
  many?: string;
  other: string;
}

export type HBFSGridMessageValue = string | CldrVariantRecord;

export type HBFSGridMessages = Readonly<Record<string, HBFSGridMessageValue>>;

export const defaultMessages = {
  // Live-region announcements (react: live-announcements.ts).
  "grid.loading": "Loading rows",
  "grid.loadedRows": { one: "{rowCount} row loaded", other: "{rowCount} rows loaded" },
  "grid.sortChanged": "Sorted by {field} {direction}",
  "grid.sortCleared": "Sort cleared",
  "grid.selectedRows": { one: "{rowCount} row selected", other: "{rowCount} rows selected" },
  "grid.allMatchingSelected": "All matching rows selected",
  "grid.rangeSelected": { one: "{cellCount} cell selected", other: "{cellCount} cells selected" },
  "grid.copiedCells": { one: "Copied {cellCount} cell", other: "Copied {cellCount} cells" },
  "grid.copiedCellsWithSkipped": {
    one: "Copied {cellCount} cells; skipped {skippedRowCount} non-data row",
    other: "Copied {cellCount} cells; skipped {skippedRowCount} non-data rows",
  },
  "grid.copyEmpty": "Nothing selected to copy.",
  "grid.copyBlocked": "Cannot copy across unloaded rows. Scroll to load them first.",

  // Selection banner (react: use-selection-banner.ts).
  "grid.selectAllExact": "Select all {count}",
  "grid.selectAllApproximate": "Select all ~{count}",
  "grid.selectAllMatching": "Select all matching rows",

  // Bulk-action announcements (react: live-announcements.ts).
  "grid.bulkActionRun": {
    one: "{label} applied to {rowCount} row",
    other: "{label} applied to {rowCount} rows",
  },
  "grid.bulkActionRunNoCount": "{label} applied to selected rows",

  // Toolbar + filter UI (base-ui: filter-messages.ts).
  "toolbar.label": "Grid toolbar",
  "filter.op.eq": "Equals",
  "filter.op.neq": "Does not equal",
  "filter.op.gt": "Greater than",
  "filter.op.gte": "Greater than or equal",
  "filter.op.lt": "Less than",
  "filter.op.lte": "Less than or equal",
  "filter.op.contains": "Contains",
  "filter.op.startsWith": "Starts with",
  "filter.op.endsWith": "Ends with",
  "filter.op.between": "Between",
  "filter.op.in": "In",
  "filter.op.notIn": "Not in",
  "filter.op.isNull": "Is empty",
  "filter.op.isNotNull": "Is not empty",
  "filter.clearAll": "Clear all filters",
  "filter.apply": "Apply",
  "filter.cancel": "Cancel",
  "filter.placeholder.text": "Filter text",
  "filter.placeholder.number": "Filter number",
  "filter.placeholder.date": "YYYY-MM-DD",
  "filter.chip.removeLabel": "Remove filter",
  "column.groupBy": "Group by {label}",
  "column.ungroup": "Ungroup {label}",

  // Column menu (base-ui: column-menu.tsx).
  "hbfs-grid.columnMenu.open": "Column menu",
  "hbfs-grid.columnMenu.sortAsc": "Sort ascending",
  "hbfs-grid.columnMenu.sortDesc": "Sort descending",
  "hbfs-grid.columnMenu.clearSort": "Clear column sort",
  "hbfs-grid.columnMenu.clearAllSorts": "Clear all sorts",
  "hbfs-grid.columnMenu.pinStart": "Pin start",
  "hbfs-grid.columnMenu.pinEnd": "Pin end",
  "hbfs-grid.columnMenu.unpin": "Unpin",
  "hbfs-grid.columnMenu.hide": "Hide column",
  "hbfs-grid.columnMenu.autosize": "Autosize column",
} as const satisfies Record<string, HBFSGridMessageValue>;

export type HBFSGridMessageKey = keyof typeof defaultMessages;

export const HBFS_GRID_MESSAGE_KEYS = Object.keys(defaultMessages) as readonly HBFSGridMessageKey[];
