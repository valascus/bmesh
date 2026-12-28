import { useEffect, useRef, useState } from "react";
import { BMeshColumnHeaderControls } from "@bmesh/base-ui";
import { BMesh, useGridApi, type ColumnHeaderSlotContext } from "@bmesh/react";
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

/**
 * Column UI: column menu (pin / unpin / hide / group), header sort + multi-sort, resize, autosize,
 * and drag reorder affordances rendered via `BMeshColumnHeaderControls`. Covered by
 * bmesh-column-ui.spec. DEV globals exposed for state assertions.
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
    <ExampleShell title="bmesh — column UI">
      <GridFrame>
        <BMesh
          aria-label="Accounts"
          requestConfirm={confirmInPage}
          api={api}
          renderColumnHeaderControls={(context: ColumnHeaderSlotContext<Row>) => (
            <BMeshColumnHeaderControls context={context} />
          )}
        />
      </GridFrame>
    </ExampleShell>
  );
};
