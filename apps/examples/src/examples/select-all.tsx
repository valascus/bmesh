import { useEffect, useRef, useState } from "react";
import { BMeshSelectAllBanner } from "@bmesh/base-ui";
import { BMesh, useGridApi, useSelectionBanner } from "@bmesh/react";
import "./styles";
import { getRowId, installDevGlobals, largeRows, makeSelectAllAdapter, type Row } from "./fixtures";
import { ExampleShell, GridFrame } from "./example-shell";

/**
 * Select-all: a `selectAllAcrossPages`-capable adapter over the 100k-row dataset (so totalCount
 * exceeds the loaded window) plus the `BMeshSelectAllBanner` driven by `useSelectionBanner`.
 * Selecting the loaded rows (Ctrl/Cmd+A) surfaces the banner; clicking it escalates to
 * all-matching. Covered by bmesh-select-all.spec.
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
    <ExampleShell title="bmesh — select all across pages">
      <BMeshSelectAllBanner context={selectionBanner} />
      <GridFrame>
        <BMesh aria-label="Accounts" api={api} />
      </GridFrame>
    </ExampleShell>
  );
};
