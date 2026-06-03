import { useEffect, useRef, useState } from "react";
import { HBFSGrid, useGridApi, useUrlState } from "@hbfs-grid/react";
import "./styles";
import {
  columns,
  getRowId,
  installDevGlobals,
  makeAdapter,
  sampleRows,
  type Row,
} from "./fixtures";
import { ExampleShell, GridFrame } from "./example-shell";

/**
 * URL state: `useUrlState(api, { namespace: "demo" })` persists the grid view (sort / filter /
 * columns / grouping) to the URL hash under `#demo=`, so the view is shareable and survives
 * reloads. The hash is orthogonal to the `?example=` query param the router reads. Clicking a
 * sortable header lands the sort in the hash. Covered by hbfs-grid-url-state.spec. DEV globals exposed
 * (incl. `patchRow`).
 */
export const UrlStateExample = () => {
  const [adapter] = useState(() => makeAdapter({ rows: sampleRows, columns }));
  const rowsRef = useRef<readonly Row[]>(sampleRows);
  const api = useGridApi<Row>({ adapter, getRowId });

  // `namespace: "demo"` is the hash key. Orthogonal to the `?example=` router param.
  useUrlState(api, { namespace: "demo" });

  useEffect(() => {
    if (!import.meta.env.DEV) return;
    return installDevGlobals(api, adapter, rowsRef);
  }, [api, adapter]);

  return (
    <ExampleShell title="hbfs-grid — URL state">
      <GridFrame>
        <HBFSGrid api={api} />
      </GridFrame>
    </ExampleShell>
  );
};
