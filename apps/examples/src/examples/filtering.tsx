import { useEffect, useRef, useState } from "react";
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
} from "./fixtures";
import { ExampleShell, GridFrame } from "./example-shell";

/**
 * Filtering: per-column filter controls (text/number/enum) + the filter chip bar in the toolbar.
 * bmesh-filtering.spec drives the `Filter: <label>` popovers, asserts `columnFilters` state and
 * AND-merged adapter queries (via `queryLog`), and clears all chips. DEV globals exposed.
 */
export const FilteringExample = () => {
  const [adapter] = useState(() => makeAdapter({ rows: sampleRows, columns }));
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
