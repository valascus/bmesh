import { formatMoney, type ColumnDef, type RowAction, type ViewState } from "@bmesh/core";
import { selectionColumn, type ReactColumnOverlay } from "@bmesh/react";
import { StatusCell, type StatusValues } from "@bmesh/finance";
import type { Item, ItemStatus, PaneKind } from "./data";

export const STATUS = {
  outstanding: { label: "Outstanding", tone: "neutral" },
  case: { label: "Outstanding, case", tone: "danger" },
  matched: { label: "Matched", tone: "success" },
  exempted: { label: "Exempted", tone: "info" },
  excluded: { label: "Excluded", tone: "info" },
} as const satisfies StatusValues & Record<ItemStatus, unknown>;
export const STATUSES = Object.keys(STATUS) as readonly ItemStatus[];
const statusLabels: Record<string, string> = Object.fromEntries(
  STATUSES.map((status) => [status, STATUS[status].label]),
);

/** `2026-12-31` as `31/12/2026`. */
export const formatDay = (value: unknown): string =>
  typeof value === "string" ? value.split("-").reverse().join("/") : "–";
export const formatAmount = ({ amount, currency }: Item): string =>
  formatMoney(amount, { currency });

type Column = ColumnDef<Item>;

/** Wider than in the prototype where the controls of a header leave no room for its words (DV-09-2). */
const common: readonly Column[] = [
  {
    id: "status",
    field: "status",
    creatable: false,
    header: "Status",
    type: "enum",
    values: STATUSES,
    width: 150,
    // By the words that the user reads, not by the keys.
    sortValue: (item) => STATUS[item.status].label,
  },
  {
    id: "notes",
    field: "notes",
    creatable: false,
    header: "Notes",
    type: "custom",
    width: 120,
    sortValue: (item) => item.notes,
    filterValue: (item) => item.noteText,
    searchText: (item) => item.noteText,
    exportValue: (item) => String(item.notes),
  },
  {
    id: "transactionDate",
    field: "transactionDate",
    creatable: { required: true },
    header: "Transaction Date",
    type: "date",
    width: 190,
  },
  {
    id: "valueDate",
    field: "valueDate",
    header: "Value Date",
    type: "date",
    width: 150,
    hidden: true,
  },
  {
    id: "description",
    field: "description",
    editable: true,
    header: "Description",
    type: "string",
    width: 260,
    truncate: true,
  },
  {
    id: "reference",
    field: "reference",
    editable: true,
    header: "Reference",
    type: "string",
    width: 140,
    lockVisible: true,
  },
  {
    id: "amount",
    field: "amount",
    header: "Amount",
    type: "currency",
    width: 140,
    creatable: { required: true },
    editable: true,
  },
  {
    id: "currency",
    field: "currency",
    header: "Currency",
    type: "string",
    width: 130,
    creatable: { required: true },
  },
  {
    id: "account",
    field: "account",
    header: "Account",
    type: "string",
    width: 150,
    creatable: { required: true },
  },
  { id: "itemType", field: "itemType", header: "Item Type", type: "string", width: 130 },
  {
    id: "createdOn",
    field: "createdOn",
    creatable: false,
    header: "Created On",
    type: "date",
    width: 160,
    hidden: true,
  },
  {
    id: "matchingRule",
    field: "matchingRule",
    creatable: false,
    header: "Matching Rule",
    type: "string",
    width: 190,
    hidden: true,
  },
  {
    id: "matchedBy",
    field: "matchedBy",
    creatable: false,
    header: "Matched By",
    type: "string",
    width: 170,
    hidden: true,
  },
  {
    id: "caseId",
    field: "caseId",
    header: "Case ID",
    type: "string",
    width: 120,
    creatable: false,
  },
];
const bankOnly: readonly Column[] = [
  {
    id: "counterparty",
    field: "counterparty",
    header: "Counterparty",
    type: "string",
    width: 220,
    truncate: true,
  },
  {
    id: "bankReference",
    field: "bankReference",
    header: "Bank Reference",
    type: "string",
    width: 160,
  },
];
const ledgerOnly: readonly Column[] = [
  { id: "glCode", field: "glCode", header: "GL Code", type: "string", width: 110 },
  { id: "period", field: "period", header: "Period", type: "string", width: 110 },
  { id: "journal", field: "journal", header: "Journal", type: "string", width: 130 },
];
const hide = (column: Column): Column => ({ ...column, hidden: true });

const SCHEMA: Record<PaneKind, readonly Column[]> = {
  standard: [
    ...common.slice(0, 2),
    {
      id: "side",
      field: "side",
      header: "Side",
      type: "string",
      width: 110,
      creatable: { required: true },
    },
    ...common.slice(2),
    ...bankOnly.map(hide),
    ...ledgerOnly.map(hide),
  ],
  bank: [...common, ...bankOnly],
  ledger: [...common, ...ledgerOnly],
};
/** What the server says about the columns of a list. */
export const schemaOf = (pane: PaneKind): readonly Column[] => SCHEMA[pane];
/** Both sides have it, so linked tables share it. */
export const isShared = (columnId: string): boolean => common.some(({ id }) => id === columnId);
/** The columns that a new list hides: "Reset columns" goes back to them. */
export const hiddenAtFirst = (pane: PaneKind): readonly string[] =>
  SCHEMA[pane].filter(({ hidden }) => hidden).map(({ id }) => id);

/**
 * The view that a new list has: the newest first. It is the page's, not the grid's: the default of the
 * grid (`getDefaultViewState`) shows every column and has no sort.
 */
export const defaultViewOf = (pane: PaneKind): ViewState => ({
  version: 1,
  columns: {
    order: SCHEMA[pane].map(({ id }) => id),
    widths: {},
    hidden: hiddenAtFirst(pane),
    pinned: {},
  },
  sort: [{ columnId: "transactionDate", direction: "desc" }],
  groupBy: [],
  filters: {},
});

/** `formatValue` is not asked for a value that is missing; a cell renderer is. */
const dash = ({ value }: { value: unknown }): string => (value == null ? "–" : String(value));

/** How this page shows the columns. */
export const overlaysOf = (
  actions: readonly RowAction<Item>[],
): readonly ReactColumnOverlay<Item>[] => [
  selectionColumn<Item>(),
  {
    id: "status",
    enumLabels: statusLabels,
    renderCell: ({ value }) => <StatusCell value={value} values={STATUS} />,
  },
  {
    id: "notes",
    formatValue: (value) => (value === 0 ? "–" : value === 1 ? "1 note" : `${String(value)} notes`),
  },
  { id: "transactionDate", formatValue: formatDay },
  { id: "valueDate", formatValue: formatDay },
  { id: "createdOn", formatValue: formatDay },
  { id: "amount", formatValue: (_, item) => formatAmount(item) },
  { id: "caseId", renderCell: dash },
  { id: "matchingRule", renderCell: dash },
  { id: "matchedBy", renderCell: dash },
  { id: "actions", type: "actions", header: "Actions", width: 90, pinned: "end", actions },
];
