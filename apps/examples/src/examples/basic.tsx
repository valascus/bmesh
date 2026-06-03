import { useEffect, useRef, useState } from "react";
import { HBFSGrid, useGridApi } from "@hbfs-grid/react";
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
 * Basic: a plain, stable representative grid (columns + data, theme/density/direction controls).
 * This is the themes/a11y visual-regression target, so it stays intentionally simple — no live
 * updates, no aggregation, no banners that would shift pixels. It installs the DEV `window.gridApi`
 * global (DEV-only, no pixel impact) so the themes spec's `waitForGrid` can await the live grid.
 */
export const BasicExample = () => {
  const [adapter] = useState(() => makeAdapter({ rows: sampleRows, columns }));
  const rowsRef = useRef<readonly Row[]>(sampleRows);
  const api = useGridApi<Row>({ adapter, getRowId });

  useEffect(() => {
    if (!import.meta.env.DEV) return;
    return installDevGlobals(api, adapter, rowsRef);
  }, [api, adapter]);

  return (
    <ExampleShell>
      <GridFrame>
        <HBFSGrid api={api} />
      </GridFrame>
    </ExampleShell>
  );
};
