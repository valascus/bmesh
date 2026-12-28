import { useEffect, useRef, useState } from "react";
import { BMesh, useGridApi, cellCopy } from "@bmesh/react";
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
  confirmInPage,
} from "./fixtures";
import { ExampleShell, GridFrame } from "./example-shell";

/**
 * Sticky pinned: pinned start/end columns (id / status / actions) plus pinned summary rows
 * top and bottom. bmesh-sticky-pinned.spec scrolls the viewport and asserts the header row and
 * the pinned cell stay anchored. Uses the large dataset so vertical/horizontal scroll is real.
 */
export const StickyPinnedExample = () => {
  const [adapter] = useState(() => makeAdapter({ rows: largeRows, columns }));
  const rowsRef = useRef<readonly Row[]>(largeRows);
  const [copier] = useState(() => cellCopy());
  const api = useGridApi<Row>({
    copier,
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
    <ExampleShell title="bmesh — sticky & pinned">
      <GridFrame>
        <BMesh aria-label="Accounts" requestConfirm={confirmInPage} api={api} />
      </GridFrame>
    </ExampleShell>
  );
};
