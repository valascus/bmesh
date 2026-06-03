import { useEffect, useRef, useState } from "react";
import { HBFSGridColumnHeaderControls } from "@hbfs-grid/base-ui";
import { HBFSGrid, useGridApi, type ColumnHeaderSlotContext } from "@hbfs-grid/react";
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
 * Column UI: column menu (pin / unpin / hide / group), header sort + multi-sort, resize, autosize,
 * and drag reorder affordances rendered via `HBFSGridColumnHeaderControls`. Covered by
 * hbfs-grid-column-ui.spec. DEV globals exposed for state assertions.
 */
export const ColumnUiExample = () => {
  const [adapter] = useState(() => makeAdapter({ rows: sampleRows, columns }));
  const rowsRef = useRef<readonly Row[]>(sampleRows);
  const api = useGridApi<Row>({ adapter, getRowId });

  useEffect(() => {
    if (!import.meta.env.DEV) return;
    return installDevGlobals(api, adapter, rowsRef);
  }, [api, adapter]);

  return (
    <ExampleShell title="hbfs-grid — column UI">
      <GridFrame>
        <HBFSGrid
          api={api}
          renderColumnHeaderControls={(context: ColumnHeaderSlotContext<Row>) => (
            <HBFSGridColumnHeaderControls context={context} />
          )}
        />
      </GridFrame>
    </ExampleShell>
  );
};
