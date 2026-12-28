import { useEffect, useRef, useState } from "react";
import type { ColumnDef } from "@bmesh/core";
import {
  BMeshColumnFilterControl,
  BMeshColumnHeaderControls,
  DefaultFilterChipBar,
} from "@bmesh/base-ui";
import {
  BMesh,
  BMeshToolbar,
  useGridApi,
  type ColumnFilterSlotContext,
  type ColumnHeaderSlotContext,
} from "@bmesh/react";
import "./styles";
import {
  columns,
  getRowId,
  installDevGlobals,
  makeAdapter,
  sampleRows,
  type Row,
  confirmInPage,
} from "./fixtures";
import { ExampleShell, GridFrame } from "./example-shell";

/** The dates of the rows are days as text: `updatedAt` as a date column gets the date fields of the filter. */
const filterColumns = columns.map((column) =>
  column.id === "updatedAt" ? ({ ...column, type: "date" } as ColumnDef<Row>) : column,
);

/**
 * Filtering: per-column filter controls (text/number/enum) + the filter chip bar in the toolbar.
 * bmesh-filtering.spec drives the `Filter: <label>` popovers, asserts `columnFilters` state and
 * AND-merged adapter queries (via `queryLog`), and clears all chips. DEV globals exposed.
 */
export const FilteringExample = () => {
  const [adapter] = useState(() => makeAdapter({ rows: sampleRows, columns: filterColumns }));
  const rowsRef = useRef<readonly Row[]>(sampleRows);
  const api = useGridApi<Row>({ adapter, getRowId });

  useEffect(() => {
    if (!import.meta.env.DEV) return;
    return installDevGlobals(api, adapter, rowsRef);
  }, [api, adapter]);

  return (
    <ExampleShell title="bmesh — column filters">
      <BMeshToolbar
        api={api}
        renderStart={(context) => <DefaultFilterChipBar context={context} />}
      />
      <GridFrame>
        <BMesh
          aria-label="Accounts"
          requestConfirm={confirmInPage}
          api={api}
          renderColumnHeaderControls={(context: ColumnHeaderSlotContext<Row>) => (
            <BMeshColumnHeaderControls context={context} />
          )}
          renderColumnFilterControl={(context: ColumnFilterSlotContext<Row>) => (
            <BMeshColumnFilterControl context={context} />
          )}
        />
      </GridFrame>
    </ExampleShell>
  );
};
