import { useEffect, useRef, useState } from "react";
import { BGrid, useGridApi } from "@bgrid/react";
import "./styles";
import {
  columns,
  getRowId,
  installDevGlobals,
  largeRows,
  makeAdapter,
  type Row,
} from "./fixtures";
import { ExampleShell, GridFrame } from "./example-shell";

/**
 * Interactions: keyboard navigation (arrows / Home / End / PageUp-Down), range selection (Shift +
 * arrows, pointer drag), select-all and Escape. A deliberately clean grid with a tall viewport so
 * rows are comfortably interactable — no banners, toolbars, or sticky panels crowding the rows.
 * Covered by bgrid-interactions.spec. DEV globals exposed for state assertions.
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
    <ExampleShell title="bgrid — interactions">
      <GridFrame>
        <BGrid api={api} />
      </GridFrame>
    </ExampleShell>
  );
};
