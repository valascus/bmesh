import { useEffect, useRef, useState } from "react";
import { BMesh, useGridApi } from "@bmesh/react";
import "./styles";
import {
  columns,
  getRowId,
  installDevGlobals,
  largeRows,
  makeAdapter,
  makeWindowedAdapter,
  type Row,
  confirmInPage,
} from "./fixtures";
import { ExampleShell, GridFrame } from "./example-shell";

/**
 * Virtualization: the 100k-row dataset to exercise windowed rendering and programmatic scrolling.
 * bmesh-virtualization.spec asserts a bounded DOM row count and that `setViewport` / `scrollToRow`
 * land the requested row in view. `&rows=N` serves N rows by window instead (T-PF-08). DEV globals
 * exposed.
 */
export const VirtualizationExample = () => {
  const [adapter] = useState(() => {
    const total = Number(new URLSearchParams(window.location.search).get("rows"));
    return total > 0 ? makeWindowedAdapter(total) : makeAdapter({ rows: largeRows, columns });
  });
  const rowsRef = useRef<readonly Row[]>(largeRows);
  const api = useGridApi<Row>({ adapter, getRowId });

  useEffect(() => {
    if (!import.meta.env.DEV) return;
    return installDevGlobals(api, adapter, rowsRef);
  }, [api, adapter]);

  return (
    <ExampleShell title="bmesh — virtualization">
      <GridFrame>
        <BMesh aria-label="Accounts" requestConfirm={confirmInPage} api={api} />
      </GridFrame>
    </ExampleShell>
  );
};
