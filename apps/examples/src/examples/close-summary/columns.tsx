/**
 * The nine columns of the close (R-PRO-44). The `ColumnDef`s carry what a server or a file reads
 * (the value roles of R-PRO-45/46); the overlays carry what the cells draw.
 */
import type { ColumnDef } from "@bmesh/core";
import type { ReactColumnOverlay } from "@bmesh/react";
import {
  DueCell,
  formatMoney,
  MatchCell,
  matchCaption,
  resolveDue,
  signOffCaption,
  SignOffCell,
  StatusCell,
  type MatchCaption,
  type MatchCounts,
  type FinanceClock,
  type StatusValues,
} from "@bmesh/finance";
import type { CloseStatus, Account } from "./fixture";

export const PERIOD = "December 2026";
const LOCALE = "en-GB";

export const STATUS: Readonly<Record<CloseStatus, StatusValues[string]>> = {
  open: { label: "Open", tone: "neutral" },
  underReview: { label: "Under review", tone: "info" },
  approved: { label: "Approved", tone: "success" },
  closed: { label: "Closed", tone: "success" },
};
export const STATUS_VALUES = Object.keys(STATUS) as CloseStatus[];
const STATUS_LABELS = Object.fromEntries(
  STATUS_VALUES.map((value) => [value, STATUS[value].label]),
);

const NO_COUNTS: MatchCounts = { auto: 0, manual: 0, tagged: 0, total: 0 };
const countsOf = (row: Account): MatchCounts => ({
  ...(row.match ?? NO_COUNTS),
  position: row.position,
});
const match = (row: Account): MatchCaption => matchCaption(countsOf(row), { locale: LOCALE });
const signOff = (row: Account, clock: FinanceClock) =>
  signOffCaption({ signOff: row.signOff, due: row.due, clock }, { locale: LOCALE });
const money = (value: unknown, row: Account): string =>
  formatMoney(typeof value === "string" ? value : null, row.currency, { locale: LOCALE });

/**
 * An amount on screen, with the minus of the totals (U+2212). `formatValue`, which is what gets copied and
 * exported, keeps the hyphen: a sheet reads no other minus.
 */
const Amount = ({ value, row }: { value: unknown; row: Account }) => (
  <span
    className="bmesh-cell-finance-money"
    data-bmesh-cell-finance-state={typeof value === "string" ? "value" : "empty"}
    style={{ whiteSpace: "nowrap", flex: "none", fontVariantNumeric: "tabular-nums" }}
  >
    {money(value, row).replace("-", "\u2212")}
  </span>
);

/**
 * What the adapter has. `clock` answers "today" for the words that depend on it. Only the status and
 * the currency group the rows.
 */
export const closeColumns = (clock: FinanceClock): readonly ColumnDef<Account>[] => [
  {
    id: "name",
    field: "name",
    header: "Account",
    type: "string",
    width: 230,
    pinned: "start",
    lockVisible: true,
    truncate: true,
    groupable: false,
  },
  {
    id: "gl",
    field: "gl",
    header: "GL codes",
    type: "string",
    width: 170,
    truncate: true,
    groupable: false,
  },
  // `match` and `signOff` are made of several fields: their value roles say what sorts and is searched.
  {
    id: "match",
    header: `Items in ${PERIOD}`,
    type: "custom",
    width: 340,
    groupable: false,
    filterUnit: "%",
    // The exact share, not the floored one of the words: 99.55% sorts above 99%.
    sortValue: (row) => match(row).sortValue,
    filterValue: (row) => match(row).sortValue,
    searchText: (row) => match(row).searchText,
    exportValue: (row) => match(row).exportValue,
  },
  {
    id: "balance",
    field: "balance",
    header: "Period-end balance",
    type: "currency",
    width: 170,
    groupable: false,
  },
  {
    id: "unexplained",
    field: "unexplained",
    header: "Unexplained",
    type: "currency",
    width: 130,
    groupable: false,
  },
  {
    id: "currency",
    field: "currency",
    header: "Currency",
    type: "string",
    width: 100,
    hidden: true,
    groupable: true,
  },
  {
    id: "status",
    field: "status",
    header: "Status",
    type: "enum",
    values: STATUS_VALUES,
    width: 130,
    groupable: true,
    searchText: (row) => STATUS[row.status].label,
    exportValue: (row) => STATUS[row.status].label,
  },
  {
    id: "signOff",
    header: "Sign-off",
    type: "custom",
    // "Not started" becomes "Overdue" with the day.
    usesClock: true,
    width: 260,
    groupable: false,
    sortValue: (row) => signOff(row, clock).sortValue,
    searchText: (row) => signOff(row, clock).searchText,
    exportValue: (row) => signOff(row, clock).exportValue,
  },
  {
    id: "due",
    field: "due",
    header: "Due",
    type: "date",
    width: 170,
    groupable: false,
    usesClock: true,
    searchText: (row) => resolveDue({ due: row.due, clock }).searchText,
  },
];

/** How the cells look. A cell that `usesClock` is drawn again when the day changes (E-136). */
export const closeOverlays = (clock: FinanceClock): readonly ReactColumnOverlay<Account>[] => [
  {
    id: "match",
    formatValue: (_, row) => match(row).caption,
    renderCell: ({ row }) => <MatchCell counts={countsOf(row)} locale={LOCALE} />,
  },
  {
    id: "balance",
    formatValue: money,
    renderCell: ({ row }) => <Amount value={row.balance} row={row} />,
  },
  {
    id: "unexplained",
    formatValue: money,
    renderCell: ({ row }) => <Amount value={row.unexplained} row={row} />,
  },
  {
    id: "status",
    enumLabels: STATUS_LABELS,
    renderCell: ({ row }) => <StatusCell value={row.status} values={STATUS} />,
  },
  {
    id: "signOff",
    formatValue: (_, row) => signOff(row, clock).caption,
    renderCell: ({ row }) => (
      <SignOffCell signOff={row.signOff} due={row.due} clock={clock} locale={LOCALE} />
    ),
  },
  {
    id: "due",
    formatValue: (_, row) => resolveDue({ due: row.due, clock }).text,
    renderCell: ({ row }) => <DueCell due={row.due} clock={clock} />,
  },
];
