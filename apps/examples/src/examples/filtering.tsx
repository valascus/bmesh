import { useEffect, useRef, useState } from "react";
import {
  HBFSGridColumnFilterControl,
  HBFSGridColumnHeaderControls,
  DefaultFilterChipBar,
} from "@hbfs-grid/base-ui";
import {
  HBFSGrid,
  HBFSGridToolbar,
  useGridApi,
  type ColumnFilterSlotContext,
  type ColumnHeaderSlotContext,
} from "@hbfs-grid/react";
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
 * hbfs-grid-filtering.spec drives the `Filter: <label>` popovers, asserts `columnFilters` state and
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
    <ExampleShell title="hbfs-grid — column filters">
      <HBFSGridToolbar
        api={api}
        renderStart={(context) => <DefaultFilterChipBar context={context} />}
      />
      <GridFrame>
        <HBFSGrid
          api={api}
          renderColumnHeaderControls={(context: ColumnHeaderSlotContext<Row>) => (
            <HBFSGridColumnHeaderControls context={context} />
          )}
          renderColumnFilterControl={(context: ColumnFilterSlotContext<Row>) => (
            <HBFSGridColumnFilterControl context={context} />
          )}
        />
      </GridFrame>
    </ExampleShell>
  );
};
