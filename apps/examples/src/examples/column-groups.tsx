import { useEffect, useState } from "react";
import { BMeshColumnHeaderControls } from "@bmesh/base-ui";
import { InMemoryAdapter, type ColumnDef, type GridApi } from "@bmesh/core";
import {
  BMesh,
  columnGroups,
  selectionColumn,
  useGridApi,
  type ColumnHeaderSlotContext,
  type ReactColumnGroup,
} from "@bmesh/react";
import "./styles";
import { ExampleShell, GridFrame } from "./example-shell";

type Row = Record<string, string | number>;

const months = Array.from({ length: 34 }, (_, i) => {
  const at = new Date(Date.UTC(2025, i, 1));
  return { id: at.toISOString().slice(0, 7), quarter: Math.floor(at.getUTCMonth() / 3) + 1, at };
});
const columns: ColumnDef<Row>[] = [
  { id: "item", field: "item", type: "string", header: "Item", width: 110 },
  { id: "date", field: "date", type: "string", header: "Date", width: 110 },
  { id: "ref", field: "ref", type: "string", header: "Reference", width: 130 },
  { id: "amount", field: "amount", type: "number", header: "Amount", width: 110 },
  { id: "account", field: "account", type: "string", header: "Account", width: 130 },
  { id: "booked", field: "booked", type: "number", header: "Booked", width: 110 },
  ...months.map(({ id, at }): ColumnDef<Row> => {
    const header = at.toLocaleString("en-US", { month: "short", timeZone: "UTC" });
    return { id, field: id, type: "number", header, width: 90 };
  }),
];
const rows: Row[] = Array.from({ length: 2_000 }, (_, i) => ({
  item: `IT-${i}`,
  date: `2027-01-${String((i % 28) + 1).padStart(2, "0")}`,
  ref: `R-${(i * 7919) % 10_000}`,
  amount: (i * 37) % 5_000,
  account: `Account ${i % 12}`,
  booked: (i * 31) % 5_000,
  ...Object.fromEntries(months.map(({ id }, m) => [id, (i * (m + 3)) % 1_000])),
}));
const getRowId = (row: Row) => String(row.item);

/** Item has no group. The quarters of 2025 have a long name over narrow columns. */
const groups: ReactColumnGroup[] = [
  { id: "bank", header: "Bank", columns: ["date", "ref", "amount"] },
  { id: "ledger", header: "Ledger", columns: ["account", "booked"] },
  ...Array.from(new Set(months.map(({ id, quarter }) => `${id.slice(0, 4)}-Q${quarter}`))).map(
    (id): ReactColumnGroup => ({
      id,
      header: id.startsWith("2025")
        ? `Quarter ${id.at(-1)} of 2025, as agreed with the auditors in spring`
        : `Q${id.at(-1)} ${id.slice(0, 4)}`,
      columns: months
        .filter((month) => `${month.id.slice(0, 4)}-Q${month.quarter}` === id)
        .map((month) => month.id),
    }),
  ),
];

const controls = (context: ColumnHeaderSlotContext<Row>) => (
  <BMeshColumnHeaderControls context={context} />
);
/** In development `window.reads` counts the requests, for the spec. */
const makeAdapter = () => {
  const adapter = new InMemoryAdapter<Row>({ rows, columns, getRowId });
  if (!import.meta.env.DEV) return adapter;
  const page = window as unknown as { reads: number };
  page.reads = 0;
  const getRows = adapter.getRows.bind(adapter);
  adapter.getRows = (...args) => {
    page.reads += 1;
    return getRows(...args);
  };
  return adapter;
};
const params = new URLSearchParams(globalThis.location?.search);

/**
 * Two-level headers over 40 columns, two of the groups with a pinned column at a side with `&pinned`. The
 * button takes the groups away and brings them back. Doubles as the fixture of bmesh-column-groups.spec;
 * `&groups=off` starts without the option.
 */
export const ColumnGroupsExample = () => {
  const [adapter] = useState(makeAdapter);
  const [isGrouped, setGrouped] = useState(params.get("groups") !== "off");
  const api = useGridApi<Row>({
    adapter,
    getRowId,
    columns: [selectionColumn()],
    initialState: params.has("pinned")
      ? { columns: { pinned: { date: "start", booked: "end" } } }
      : {},
    // Made in the render, as an app may: an equal value changes nothing.
    columnGroups: isGrouped ? columnGroups(groups) : undefined,
  });
  useEffect(() => {
    if (!import.meta.env.DEV) return undefined;
    const page = window as unknown as { gridApi?: GridApi<Row> };
    page.gridApi = api;
    return () => {
      delete page.gridApi;
    };
  }, [api]);

  return (
    <ExampleShell
      title="bmesh — column groups"
      toolbarExtras={
        <label>
          <input
            type="checkbox"
            checked={isGrouped}
            onChange={(event) => setGrouped(event.currentTarget.checked)}
          />{" "}
          Groups
        </label>
      }
    >
      <GridFrame>
        <BMesh api={api} aria-label="Items" renderColumnHeaderControls={controls} />
      </GridFrame>
    </ExampleShell>
  );
};
