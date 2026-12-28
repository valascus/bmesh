/** A CLDR plural variant record. Only `other` is required; missing categories fall back to `other`. */
export interface CldrVariantRecord {
  zero?: string;
  one?: string;
  two?: string;
  few?: string;
  many?: string;
  other: string;
}

export type BMeshMessageValue = string | CldrVariantRecord;

export type BMeshMessages = Readonly<Record<string, BMeshMessageValue>>;

/** @internal The messages that the grid itself uses: all that a grid without the other packages bundles. */
export const gridMessages = {
  // Live-region announcements (react: live-announcements.ts).
  "grid.loading": "Loading rows",
  "grid.loadedRows": { one: "{rowCount} row loaded", other: "{rowCount} rows loaded" },
  "grid.sortChanged": "Sorted by {field} {direction}",
  "grid.sortCleared": "Sort cleared",
  "grid.selectedRows": { one: "{rowCount} row selected", other: "{rowCount} rows selected" },
  "grid.selectedRowsApproximate": {
    one: "About {rowCount} row selected",
    other: "About {rowCount} rows selected",
  },
  "grid.selectedRowsUnknown": "Rows selected",
  "grid.hiddenRowsDeselected": {
    one: "{rowCount} selected row that the filter hides was deselected",
    other: "{rowCount} selected rows that the filter hides were deselected",
  },
  "grid.allMatchingSelected": "All matching rows selected",
  "grid.rangeSelected": { one: "{cellCount} cell selected", other: "{cellCount} cells selected" },
  "grid.rangeResolving": "Selecting rows… Press Esc to cancel.",
  "grid.rangeCapped": {
    one: "The range was limited to {rowCount} row",
    other: "The range was limited to {rowCount} rows",
  },
  "grid.rangeFailed": "The range was not selected.",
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
  "grid.selectLoadedOnly": "Rows that are not loaded cannot be selected during this search",

  // Bulk-action announcements (react: live-announcements.ts).
  "grid.bulkActionRun": {
    one: "{label} applied to {rowCount} row",
    other: "{label} applied to {rowCount} rows",
  },
  "grid.bulkActionRunNoCount": "{label} applied to selected rows",

  // Group rows (react: group-row.tsx).
  "bmesh.tree.show": "Show the {count} lines of {label}",
  "bmesh.tree.hide": "Hide the {count} lines of {label}",
  "bmesh.tree.loading": "Loading lines",
  "bmesh.tree.error": "Lines could not be loaded",
  "bmesh.tree.empty": "No lines",
  "bmesh.group.expand": "Show {label}",
  "bmesh.group.collapse": "Hide {label}",
  "bmesh.group.locked": "The rows of this group cannot be shown on their own",
  "bmesh.group.label": "{header}: {value}",
  "bmesh.group.empty": "(empty)",
  "totals.unknown": "not known",
  "bmesh.group.itemCount": { one: "{count} item", other: "{count} items" },

  // Header cell and row actions (react: header-cell.tsx, actions-cell.tsx).
  "bmesh.header.sortPriority": "Sort priority {position}",
  "bmesh.header.resize": "Resize {label}",
  "bmesh.header.dropRefused": "Cannot drop here. Use the column menu to change pinning.",
  "bmesh.actions.more": "More actions",
  "bmesh.actions.moreFor": "More actions: {rowName}",
  "grid.rowNameFallback": "item without a reference",
  // The value of a boolean column (core: default-format-value.ts).
  "grid.yes": "Yes",
  "grid.no": "No",

  // Body states and footer (react: slots.tsx, parts.tsx).
  "bmesh.state.retry": "Try again",
  "bmesh.state.noRows": "No rows yet.",
  "bmesh.state.noMatch": "No rows match.",
  "bmesh.state.clearFilters": "Clear filters",
  "footer.count": { one: "{count} row", other: "{count} rows" },
  "footer.countApproximate": "About {count} rows",

  // Row-action warnings (react: action-runner.ts, use-confirm-dialog-state.ts).
  "bmesh.action.failed": 'Action "{actionId}" failed.',
  "bmesh.action.confirmDismissed":
    'Action "{actionId}" was dismissed because its target row was removed.',
  "bmesh.action.notAllowed": 'Action "{actionId}" did not run: the row does not allow it any more.',
} as const satisfies Record<string, BMeshMessageValue>;

/** The messages of the totals row (react: totals-footer.tsx), an import of its own. */
export const totalsMessages = {
  "totals.label": { one: "Total, {count} item", other: "Total, {count} items" },
  "totals.labelApproximate": "Total, about {count} items",
  "totals.labelUncounted": "Total",
  "totals.unknownWhy": "An amount could not be read, so this total is not known.",
  "totals.failed": "The totals could not be loaded.",
} as const satisfies Record<string, BMeshMessageValue>;

/** What `cellCopy()` says besides the messages of the grid. */
export const copyMessages = {
  "grid.copyReading": "Reading rows to copy…",
  "grid.copyRefused": {
    one: "Copy up to {limit} row at a time",
    other: "Copy up to {limit} rows at a time",
  },
  "grid.copiedSaved": {
    one: "Cells copied: {cellCount}. {unsavedCells} has a change that is not saved; its saved value was copied.",
    other:
      "Cells copied: {cellCount}. {unsavedCells} have changes that are not saved; their saved values were copied.",
  },
  "grid.copyDenied": "Copy was blocked by the browser",
  "grid.copyFailed": "The rows could not be read. Nothing was copied.",
} as const satisfies Record<string, BMeshMessageValue>;

/** The messages of the checkbox column (react: selection-column.tsx), an import of its own. */
export const selectionMessages = {
  "bmesh.group.select": {
    one: "Select the {count} item in {label}",
    other: "Select the {count} items in {label}",
  },
  "bmesh.group.selectUncounted": "Select the items in {label}",
  "bmesh.selection.column": "Selection",
  "bmesh.selection.row": "Select {rowName}",
  "bmesh.selection.loadedRows": "Select the loaded rows",
  "bmesh.selection.updating": "Updating selection",
  "bmesh.selection.noGroups": "Whole groups cannot be selected during this search",
  "bmesh.selection.noGroup": "This group cannot be selected as a whole",
} as const satisfies Record<string, BMeshMessageValue>;

/** The messages of the packages around the grid. */
const uiMessages = {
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
  "bmesh.columnMenu.open": "Column menu",
  "bmesh.columnMenu.ariaLabel": "{menu}: {label}",
  "bmesh.columnMenu.filtered": "{menu}: {label}, filtered",
  "bmesh.columnMenu.sortAsc": "Sort ascending",
  "bmesh.columnMenu.sortDesc": "Sort descending",
  "bmesh.columnMenu.clearSort": "Clear column sort",
  "bmesh.columnMenu.clearAllSorts": "Clear all sorts",
  "bmesh.columnMenu.pinStart": "Pin start",
  "bmesh.columnMenu.pinEnd": "Pin end",
  "bmesh.columnMenu.unpin": "Unpin",
  "bmesh.columnMenu.hide": "Hide column",
  "bmesh.columnMenu.autosize": "Autosize column",
  "bmesh.columnMenu.alwaysShown": "Hide column (always shown)",
  "bmesh.columnMenu.shownForItems": "Hide column (shown while you create items)",
  "bmesh.columnMenu.unpinFixed": "Unpin (always pinned)",
  "bmesh.columnMenu.moved": "{label} moved to position {position} of {count} visible columns",
  "bmesh.columnMenu.narrower": "Narrower",
  "bmesh.columnMenu.wider": "Wider",
  "bmesh.columnMenu.width": "{width} px",
  "bmesh.columnMenu.moveLeft": "Move left",
  "bmesh.columnMenu.moveRight": "Move right",

  // Column chooser and the "+" of a header (react: use-column-chooser.ts; base-ui: column-chooser.tsx,
  // column-insert.tsx).
  "bmesh.columns.title": "Columns",
  "bmesh.columns.count": "{visible} of {total} shown",
  "bmesh.columns.search": "Find a column",
  "bmesh.columns.noMatch": "No column has this name.",
  "bmesh.columns.zoneStart": "Pinned to the start",
  "bmesh.columns.zoneMain": "Not pinned",
  "bmesh.columns.zoneEnd": "Pinned to the end",
  "bmesh.columns.alwaysShown": "(always shown)",
  "bmesh.columns.shownForItems": "(shown while you create items)",
  "bmesh.columns.otherZone":
    "A column moves among those pinned as it is. Pin or unpin it to move it elsewhere.",
  "bmesh.columns.notHidden": "{label} is not hidden",
  "bmesh.columns.linked": "(linked)",
  "bmesh.columns.move": "Move {label}, position {position} of {count}",
  "bmesh.columns.moved": "{label} moved to position {position} of {count}",
  "bmesh.columns.shown": "{label} is shown",
  "bmesh.columns.hidden": "{label} is hidden",
  "bmesh.columns.pinnedStart": "{label} is pinned to the start",
  "bmesh.columns.pinnedEnd": "{label} is pinned to the end",
  "bmesh.columns.unpinned": "{label} is not pinned any more",
  "bmesh.columns.width": "{label} is {width} px wide",
  "bmesh.columns.reset": "Reset columns",
  "bmesh.columns.resetDone": "The columns are as they were at first",
  "bmesh.columns.close": "Close",
  "bmesh.columns.insert": "Add a column after {label}",
  "bmesh.columns.allShown": "All columns are shown.",

  // Toolbar parts (base-ui: toolbar-parts.tsx).
  "toolbar.search": "Search",
  "toolbar.filters": { one: "{count} filter", other: "{count} filters" },
  "toolbar.noFilters": "No filters",
  "toolbar.removeFilter": "Remove filter: {label}",
  "toolbar.clear": "Clear filters",
  "toolbar.columnFilter": "{label}: {value}",
  "toolbar.pageFilter": "Filter of the page",
  "toolbar.sort": "Sort",
  "toolbar.sortAsc": "{label}, ascending",
  "toolbar.sortDesc": "{label}, descending",
  "toolbar.turnAsc": "Sort {label} ascending",
  "toolbar.turnDesc": "Sort {label} descending",
  "toolbar.removeSort": "Stop sorting by {label}",
  "toolbar.noSort": "The rows are not sorted.",
  "toolbar.cannotGroup": "The rows cannot be grouped by {label}",
  "toolbar.exportRunning": "An export is running",
  "toolbar.addGroup": "Group",
  "toolbar.removeGroup": "Stop grouping by {label}",
  "toolbar.noGroups": "No column to group by.",
  "toolbar.customise": "Customise",
  "toolbar.density": "Row height",
  "toolbar.density.compact": "Compact",
  "toolbar.density.normal": "Normal",
  "toolbar.density.comfortable": "Comfortable",
  "toolbar.banded": "Banded rows",
  "toolbar.lines": "Lines",
  "toolbar.lines.horizontal": "Between rows",
  "toolbar.lines.all": "Between rows and columns",
  "toolbar.lines.none": "None",

  // Bulk toolbar, selection banner, confirm dialog (base-ui).
  "bmesh.bulk.label": "Bulk actions",
  "bmesh.bulk.allMatching": "All matching rows selected",
  "bmesh.bulk.count": "{count} selected",
  "bmesh.bulk.countApproximate": "About {count} selected",
  "bmesh.bulk.clear": "Clear",
  "bmesh.selection.clear": "Clear selection",
  "bmesh.confirm.title": "Confirm action",
  "bmesh.confirm.confirm": "Confirm",
  "bmesh.confirm.cancel": "Cancel",

  // Export menu (base-ui: export-menu.tsx).
  "bmesh.export.menuLabel": "Export",
  "bmesh.export.csv": "Export CSV",
  "bmesh.export.excel": "Export Excel",
  "bmesh.export.print": "Print",

  // Column filter control (base-ui: column-filter-control.tsx).
  "filter.operator": "Operator",
  "filter.rangeStart": "{label} start",
  "filter.rangeEnd": "{label} end",
  "filter.rangeReversed": "Not applied: the start is after the end.",
  "filter.rangeNeedsBoth": "Enter both values.",
  "filter.rangeMatchesNothing": "No row can match: the start is after the end.",
  "filter.trigger": "Filter: {label}",
  "filter.triggerText": "Filter",
  "filter.boolean.true": "True",
  "filter.boolean.false": "False",
  "filter.enumTooMany":
    "Supply a custom renderColumnFilterControl for more than {max} enum values.",
} as const satisfies Record<string, BMeshMessageValue>;

/** What the editors of `@bmesh/editing` say about a value, in a cell and in a new item (validators.ts, normalise.ts). */
export const fieldMessages = {
  "editing.invalidNumber": "Enter a valid number",
  "editing.wholeNumber": "Enter a whole number",
  "editing.decimalPlaces": {
    one: "Enter a number with up to {places} decimal place",
    other: "Enter a number with up to {places} decimal places",
  },
  "editing.maxLength": {
    one: "Use {max} character or fewer",
    other: "Use {max} characters or fewer",
  },
  "editing.invalidDate": "Enter a valid date",
  "editing.required": "Enter a value",
  "editing.saveFailedUnknown": "the server gave no reason",
  "editing.noAnswer": "the server did not answer",
  "editing.paste.unknownOption": '"{value}" is not one of the available options',
  "editing.paste.invalidNumber": '"{value}" is not a valid number',
  "editing.paste.invalidDate": '"{value}" is not a valid date',
  "editing.paste.cellTooLong": "The pasted value is longer than {max} characters",
} as const satisfies Record<string, BMeshMessageValue>;

/** Cell editing (editing: cell/), an import of its own. */
export const cellEditingMessages = {
  "editing.cellLabel": "{header} of {row}",
  "editing.saving": "Saving",
  "editing.saved": "Saved",
  "editing.saveFailed": "Could not save: {message}",
  "editing.rowRemoved": "This item was removed",
  "editing.rowLocked": "This item can no longer be edited",
  "editing.leftFilter": "Item no longer matches the filter",
  "editing.rowWent": "{row} went to its place in the list",
  "editing.changedRemotely": "Changed by someone else: now {value}",
  "editing.draft": "Not saved yet",
  "editing.unknown": "Checking what the server has",
  "editing.serverHas": "The server has {value}",
  "editing.hidden": {
    one: "{count} change that is not on screen is not saved",
    other: "{count} changes that are not on screen are not saved",
  },
  "editing.discard": "Discard",
  "editing.discarded": "Your change was not saved",
} as const satisfies Record<string, BMeshMessageValue>;

/** New items and their paste (editing: draft/, paste.ts), an import of its own. */
export const draftMessages = {
  "editing.paste.tooLarge": "The pasted text is too large to import (limit {limit} bytes)",
  "editing.paste.invalidInput": "The pasted content could not be read",
  "editing.paste.unknownColumn": "The paste target column is not available",
  "editing.paste.noCreatableColumns": "There is no editable column to paste into",
  "editing.maxDrafts": {
    one: "At most {max} draft can be created at once.",
    other: "At most {max} drafts can be created at once.",
  },
  "editing.draftBand": "New items",
  "editing.draftLabel": "{header}, new item {number}",
  "editing.draftStatus": "New",
  "editing.draftAdded": "New item {number}",
  "editing.draftRemove": "Remove new item {number}",
  "editing.draftRemoved": "New item removed",
  "editing.draftDuplicate": "Duplicate new item {number}",
  "editing.draftsDiscarded": "New items discarded",
  "editing.draftsInvalid": {
    one: "{count} new item needs fixing before it can be created",
    other: "{count} new items need fixing before they can be created",
  },
  "editing.createEmpty": "Enter at least one item to create",
  "editing.creating": { one: "Creating {count} item", other: "Creating {count} items" },
  "editing.created": { one: "{count} item created", other: "{count} items created" },
  "editing.createdHidden": {
    one: "{count} is hidden by the search or filters",
    other: "{count} are hidden by the search or filters",
  },
  "editing.createFailed": "Could not create: {message}",
  "editing.createRefused": {
    one: "{count} item was not created",
    other: "{count} items were not created",
  },
  "editing.createUnsure":
    "This item may have been created: {message}. Check before you create it again",
  "editing.createUnclear": "the server did not say whether it was",
  "editing.createdBefore":
    "This item was created, but without your last changes. Change the created item, and remove this one",
  "editing.pasted": { one: "{count} row pasted", other: "{count} rows pasted" },
  "editing.pasteTruncated": {
    one: "Only the first {count} row was pasted",
    other: "Only the first {count} rows were pasted",
  },
  "editing.pasteDropped": {
    one: "{count} cell did not fit and was left out",
    other: "{count} cells did not fit and were left out",
  },
  "editing.pasteSkipped": "Cannot be filled in, so left out: {columns}",
  "editing.pasteProblems": {
    one: "{count} cell needs fixing",
    other: "{count} cells need fixing",
  },
  "editing.pasteLocked": "Items that are being created cannot be changed",
} as const satisfies Record<string, BMeshMessageValue>;

/** Rows of a form that are edited as a whole (editing: row/), an import of its own. */
export const rowEditingMessages = {
  "editing.row.label": "Row {number}",
  "editing.row.field": "{header}, row {number}",
  "editing.row.checking": "Checking the row",
  "editing.row.checkFailed": "It could not be checked. Try again",
  "editing.row.invalid": {
    one: "{count} row needs fixing",
    other: "{count} rows need fixing",
  },
  "editing.row.refused": "Not sent: the form has an error outside of these rows",
  "editing.row.max": {
    one: "At most {max} row is possible",
    other: "At most {max} rows are possible",
  },
  "editing.row.min": {
    one: "At least {min} row is needed",
    other: "At least {min} rows are needed",
  },
  "editing.row.removed": "Row removed",
  "editing.row.pasteRefused": {
    one: "{count} cell cannot be changed and was left out",
    other: "{count} cells cannot be changed and were left out",
  },
} as const satisfies Record<string, BMeshMessageValue>;

/**
 * @internal The texts of the grid and of its menus, filters and toolbars, without those of the editors:
 * a page with a column menu does not bundle what `@bmesh/editing` says.
 */
export const shellMessages: typeof gridMessages & typeof uiMessages = /* @__PURE__ */ Object.assign(
  {},
  gridMessages,
  uiMessages,
);

/** The English catalog. */
export const defaultMessages: typeof gridMessages &
  typeof totalsMessages &
  typeof copyMessages &
  typeof selectionMessages &
  typeof uiMessages &
  typeof fieldMessages &
  typeof cellEditingMessages &
  typeof draftMessages &
  typeof rowEditingMessages = /* @__PURE__ */ Object.assign(
  {},
  gridMessages,
  totalsMessages,
  copyMessages,
  selectionMessages,
  uiMessages,
  fieldMessages,
  cellEditingMessages,
  draftMessages,
  rowEditingMessages,
);

/** @internal The keys of {@link gridMessages}. */
export type GridMessageKey = keyof typeof gridMessages;
/** @internal The keys of {@link shellMessages}. */
export type ShellMessageKey = keyof typeof shellMessages;
export type TotalsMessageKey = keyof typeof totalsMessages;
export type SelectionMessageKey = keyof typeof selectionMessages;
export type BMeshMessageKey = keyof typeof defaultMessages;

export const BMESH_MESSAGE_KEYS = /* @__PURE__ */ Object.keys(
  defaultMessages,
) as readonly BMeshMessageKey[];
