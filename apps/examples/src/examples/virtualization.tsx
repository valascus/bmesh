import { useEffect, useRef, useState } from "react";
import { HBFSGrid, useGridApi } from "@hbfs-grid/react";
import "./styles";
import { columns, getRowId, installDevGlobals, largeRows, makeAdapter, type Row } from "./fixtures";
import { ExampleShell, GridFrame } from "./example-shell";

/**
 * Virtualization: the 100k-row dataset to exercise windowed rendering and programmatic scrolling.
 * hbfs-grid-virtualization.spec asserts a bounded DOM row count and that `setViewport` / `scrollToRow`
 * land the requested row in view. DEV globals exposed.
 */
export const VirtualizationExample = () => {
  const [adapter] = useState(() => makeAdapter({ rows: largeRows, columns }));
  const rowsRef = useRef<readonly Row[]>(largeRows);
  const api = useGridApi<Row>({ adapter, getRowId });

  useEffect(() => {
    if (!import.meta.env.DEV) return;
    return installDevGlobals(api, adapter, rowsRef);
  }, [api, adapter]);

  return (
    <ExampleShell title="hbfs-grid — virtualization">
      <GridFrame>
        <HBFSGrid api={api} />
      </GridFrame>
    </ExampleShell>
  );
};
