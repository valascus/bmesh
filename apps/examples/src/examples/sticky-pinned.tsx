import { useEffect, useRef, useState } from "react";
import { HBFSGrid, useGridApi } from "@hbfs-grid/react";
import "./styles";
import {
  columns,
  getRowId,
  installDevGlobals,
  largeRows,
  makeAdapter,
  pinnedBottomRows,
  pinnedTopRows,
  type Row,
} from "./fixtures";
import { ExampleShell, GridFrame } from "./example-shell";

/**
 * Sticky pinned: pinned start/end columns (id / status / actions) plus pinned summary rows
 * top and bottom. hbfs-grid-sticky-pinned.spec scrolls the viewport and asserts the header row and
 * the pinned cell stay anchored. Uses the large dataset so vertical/horizontal scroll is real.
 */
export const StickyPinnedExample = () => {
  const [adapter] = useState(() => makeAdapter({ rows: largeRows, columns }));
  const rowsRef = useRef<readonly Row[]>(largeRows);
  const api = useGridApi<Row>({
    adapter,
    getRowId,
    pinnedTop: pinnedTopRows,
    pinnedBottom: pinnedBottomRows,
  });

  useEffect(() => {
    if (!import.meta.env.DEV) return;
    return installDevGlobals(api, adapter, rowsRef);
  }, [api, adapter]);

  return (
    <ExampleShell title="hbfs-grid — sticky & pinned">
      <GridFrame>
        <HBFSGrid api={api} />
      </GridFrame>
    </ExampleShell>
  );
};
