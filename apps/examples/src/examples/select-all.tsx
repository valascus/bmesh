import { useEffect, useRef, useState } from "react";
import { HBFSGridSelectAllBanner } from "@hbfs-grid/base-ui";
import { HBFSGrid, useGridApi, useSelectionBanner } from "@hbfs-grid/react";
import "./styles";
import { getRowId, installDevGlobals, largeRows, makeSelectAllAdapter, type Row } from "./fixtures";
import { ExampleShell, GridFrame } from "./example-shell";

/**
 * Select-all: a `selectAllAcrossPages`-capable adapter over the 100k-row dataset (so totalCount
 * exceeds the loaded window) plus the `HBFSGridSelectAllBanner` driven by `useSelectionBanner`.
 * Selecting the loaded rows (Ctrl/Cmd+A) surfaces the banner; clicking it escalates to
 * all-matching. Covered by hbfs-grid-select-all.spec.
 */
export const SelectAllExample = () => {
  const [adapter] = useState(() => makeSelectAllAdapter());
  const rowsRef = useRef<readonly Row[]>(largeRows);
  const api = useGridApi<Row>({ adapter, getRowId });
  const selectionBanner = useSelectionBanner(api);

  useEffect(() => {
    if (!import.meta.env.DEV) return;
    return installDevGlobals(api, adapter, rowsRef);
  }, [api, adapter]);

  return (
    <ExampleShell title="hbfs-grid — select all across pages">
      <HBFSGridSelectAllBanner context={selectionBanner} />
      <GridFrame>
        <HBFSGrid api={api} />
      </GridFrame>
    </ExampleShell>
  );
};
