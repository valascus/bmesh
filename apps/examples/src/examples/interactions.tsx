import { useEffect, useRef, useState } from "react";
import { BMesh, useGridApi } from "@bmesh/react";
import "./styles";
import {
  columns,
  getRowId,
  installDevGlobals,
  largeRows,
  makeAdapter,
  type Row,
  confirmInPage,
} from "./fixtures";
import { ExampleShell, GridFrame } from "./example-shell";

/**
 * Interactions: keyboard navigation (arrows / Home / End / PageUp-Down), range selection (Shift +
 * arrows, pointer drag), select-all and Escape. A deliberately clean grid with a tall viewport so
 * rows are comfortably interactable — no banners, toolbars, or sticky panels crowding the rows.
 * Covered by bmesh-interactions.spec. DEV globals exposed for state assertions.
 */
export const InteractionsExample = () => {
  const [adapter] = useState(() => makeAdapter({ rows: largeRows, columns }));
  const rowsRef = useRef<readonly Row[]>(largeRows);
  const api = useGridApi<Row>({ adapter, getRowId });

  useEffect(() => {
    if (!import.meta.env.DEV) return;
    return installDevGlobals(api, adapter, rowsRef);
  }, [api, adapter]);

  return (
    <ExampleShell title="bmesh — interactions">
      <GridFrame>
        <BMesh aria-label="Accounts" requestConfirm={confirmInPage} api={api} />
      </GridFrame>
    </ExampleShell>
  );
};
