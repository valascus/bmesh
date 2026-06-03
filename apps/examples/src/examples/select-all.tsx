import { useEffect, useRef, useState } from "react";
import { BGridSelectAllBanner } from "@bgrid/base-ui";
import { BGrid, useGridApi, useSelectionBanner } from "@bgrid/react";
import "./styles";
import {
  getRowId,
  installDevGlobals,
  largeRows,
  makeSelectAllAdapter,
  type Row,
} from "./fixtures";
import { ExampleShell, GridFrame } from "./example-shell";

/**
 * Select-all: a `selectAllAcrossPages`-capable adapter over the 100k-row dataset (so totalCount
 * exceeds the loaded window) plus the `BGridSelectAllBanner` driven by `useSelectionBanner`.
 * Selecting the loaded rows (Ctrl/Cmd+A) surfaces the banner; clicking it escalates to
 * all-matching. Covered by bgrid-select-all.spec.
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
    <ExampleShell title="bgrid — select all across pages">
      <BGridSelectAllBanner context={selectionBanner} />
      <GridFrame>
        <BGrid api={api} />
      </GridFrame>
    </ExampleShell>
  );
};
