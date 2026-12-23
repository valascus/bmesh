import { useEffect, useRef, useState } from "react";
import {
  BMeshColumnChooser,
  BMeshColumnHeaderControls,
  BMeshToolbarCustomise,
  BMeshToolbarFilters,
  BMeshToolbarGroups,
  BMeshToolbarSearch,
} from "@bmesh/base-ui";
import {
  computeColumns,
  InMemoryAdapter,
  querySurface,
  type ColumnDef,
  type GridApi,
  type GridState,
} from "@bmesh/core";
import { BMesh, useGridApi, useToolbarModel, type ColumnHeaderSlotContext } from "@bmesh/react";
import "./styles";
import {
  actionsColumn,
  dataColumns,
  getRowId,
  installDevGlobals,
  sampleRows,
  type Row,
} from "./fixtures";
import { ExampleShell, GridFrame } from "./example-shell";

const columns: ColumnDef<Row>[] = [
  ...dataColumns.map((column) =>
    column.id === "account" ? { ...column, lockVisible: true } : column,
  ),
  actionsColumn,
];
/** What the grid starts with, and what "Reset columns" goes back to. */
const firstColumns = { hidden: ["segment", "rank"] };
const initialState = {
  columns: { order: [], widths: {}, pinned: {}, ...firstColumns },
} as unknown as GridState<Row>;

const controls = (context: ColumnHeaderSlotContext<Row>) => (
  <BMeshColumnHeaderControls context={context} insert />
);

/** The app composes its toolbar; every part reads the one model. */
const Toolbar = ({ api }: { api: GridApi<Row> }) => {
  const model = useToolbarModel(api);
  return (
    <>
      <BMeshToolbarSearch api={api} model={model} />
      <BMeshToolbarFilters api={api} model={model} />
      <BMeshToolbarGroups api={api} model={model} />
      <BMeshColumnChooser api={api} defaults={firstColumns} />
      <BMeshToolbarCustomise api={api} model={model} />
    </>
  );
};

/**
 * Managing columns: the chooser above the grid, the menu of each header and the "+" at its edge. The
 * account is always shown; Segment and Rank, a computed column, are hidden at first. Doubles as the
 * fixture of bmesh-columns.spec.
 */
export const ColumnsExample = () => {
  const [adapter] = useState(
    () =>
      new InMemoryAdapter<Row>({
        rows: sampleRows,
        columns,
        getRowId,
        computedColumns: computeColumns((_, row: Row) => 100 - row.score),
      }),
  );
  const rowsRef = useRef<readonly Row[]>(sampleRows);
  const api = useGridApi<Row>({
    adapter,
    getRowId,
    initialState,
    querySurface: querySurface({
      computedColumns: [
        { id: "rank", header: "Rank", expression: "100 - score", dataType: "number" },
      ],
    }),
  });

  useEffect(() => {
    if (!import.meta.env.DEV) return;
    return installDevGlobals(api, adapter, rowsRef);
  }, [api, adapter]);

  return (
    <ExampleShell title="bmesh — managing columns" toolbarExtras={<Toolbar api={api} />}>
      <GridFrame>
        <BMesh api={api} aria-label="Accounts" renderColumnHeaderControls={controls} />
      </GridFrame>
    </ExampleShell>
  );
};
