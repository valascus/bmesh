import { useEffect, useRef, useState } from "react";
import { BMeshColumnHeaderControls } from "@bmesh/base-ui";
import { childRows, ok } from "@bmesh/core";
import {
  BMesh,
  selectionColumn,
  useGridApi,
  useGridSelector,
  type ColumnHeaderSlotContext,
} from "@bmesh/react";
import "./styles";
import {
  dataColumns,
  getRowId,
  installDevGlobals,
  largeRows,
  makeSelectAllAdapter,
  type Row,
} from "./fixtures";
import { ExampleShell, GridFrame } from "./example-shell";

/** `account` is pinned too: the checkboxes stay before it. */
const columns = [selectionColumn<Row>(), { id: "account", pinned: "start" as const }];
const withoutHeader = [selectionColumn<Row>({ header: "none" }), columns[1]!];

const interaction = {
  rowClick: "open" as const,
  rowName: (row: Row) => row.account,
  isRowSelectable: (row: Row) => row.id !== "3",
};
const lines = childRows();

/** 100,000 rows, of which row 1 has two lines. */
const makeAdapter = () =>
  Object.assign(makeSelectAllAdapter(), {
    columns: dataColumns.map((column) => ({ ...column })),
    childCount: (row: Row) => (row.id === "1" ? 2 : 0),
    getChildren: async (id: string) =>
      ok(id === "1" ? ["1/a", "1/b"].map((line) => ({ ...largeRows[1]!, id: line })) : []),
  });

/**
 * The checkbox column: rows, ranges, groups and every matching row. `&header=none` leaves out the
 * checkbox for all rows. Covered by bmesh-selection-column.spec.
 */
export const SelectionColumnExample = () => {
  const [adapter] = useState(makeAdapter);
  const [hasHeader] = useState(
    () => new URLSearchParams(globalThis.location?.search).get("header") !== "none",
  );
  const rowsRef = useRef<readonly Row[]>(largeRows);
  const api = useGridApi<Row>({
    adapter,
    getRowId,
    columns: hasHeader ? columns : withoutHeader,
    interaction,
    childRows: lines,
  });
  const { value, precision } = useGridSelector(api, (state) => state.selectionCount);

  useEffect(() => {
    if (!import.meta.env.DEV) return;
    return installDevGlobals(api, adapter, rowsRef);
  }, [api, adapter]);

  return (
    <ExampleShell
      title="bmesh — checkbox column"
      toolbarExtras={
        <>
          <button type="button" onClick={() => api.setGroupBy([{ field: "region" }])}>
            Group by region
          </button>
          <button
            type="button"
            onClick={() =>
              api.setFilter({
                kind: "predicate",
                predicate: { field: "account", op: "eq", value: "nobody" },
              })
            }
          >
            Filter to nothing
          </button>
          <output data-testid="selected">
            {precision === "exact" ? value : `about ${value}`} selected
          </output>
        </>
      }
    >
      <GridFrame>
        <BMesh
          api={api}
          aria-label="Accounts"
          renderColumnHeaderControls={(context: ColumnHeaderSlotContext<Row>) => (
            <BMeshColumnHeaderControls context={context} />
          )}
        />
      </GridFrame>
    </ExampleShell>
  );
};
