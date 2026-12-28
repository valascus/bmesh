import { useEffect, useRef, useState } from "react";
import { BMesh, useGridApi, useUrlState } from "@bmesh/react";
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
 * URL state: `useUrlState(api, { namespace: "demo" })` persists the grid view (sort / filter /
 * columns / grouping) to the URL hash under `#demo=`, so the view is shareable and survives
 * reloads. The hash is orthogonal to the `?example=` query param the router reads. Clicking a
 * sortable header lands the sort in the hash. Covered by bmesh-url-state.spec. DEV globals exposed
 * (incl. `patchRow`). With `&history=push` each change is an entry of the history.
 */
export const UrlStateExample = () => {
  const [adapter] = useState(() => makeAdapter({ rows: sampleRows, columns }));
  const rowsRef = useRef<readonly Row[]>(sampleRows);
  const api = useGridApi<Row>({ adapter, getRowId });

  // `namespace: "demo"` is the hash key. Orthogonal to the `?example=` router param.
  const isPush = new URLSearchParams(window.location.search).get("history") === "push";
  useUrlState(api, { namespace: "demo", history: isPush ? "push" : "replace" });

  useEffect(() => {
    if (!import.meta.env.DEV) return;
    return installDevGlobals(api, adapter, rowsRef);
  }, [api, adapter]);

  return (
    <ExampleShell title="bmesh — URL state">
      <GridFrame>
        <BMesh aria-label="Accounts" requestConfirm={confirmInPage} api={api} />
      </GridFrame>
    </ExampleShell>
  );
};
