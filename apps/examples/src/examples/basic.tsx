import { useState } from "react";
import { HBFSGrid, useGridApi } from "@hbfs-grid/react";
import "./styles";
import { columns, getRowId, makeAdapter, sampleRows, type Row } from "./fixtures";
import { ExampleShell, GridFrame } from "./example-shell";

/**
 * Basic: a plain, stable representative grid (columns + data, theme/density/direction controls).
 * This is the default example and the visual-regression target for the themes spec, so it stays
 * intentionally simple — no live updates, no aggregation, no banners that would shift pixels.
 */
export const BasicExample = () => {
  const [adapter] = useState(() => makeAdapter({ rows: sampleRows, columns }));
  const api = useGridApi<Row>({ adapter, getRowId });

  return (
    <ExampleShell>
      <GridFrame>
        <HBFSGrid api={api} />
      </GridFrame>
    </ExampleShell>
  );
};
