import { useState } from "react";
import { BMeshExportMenu, DataGrid } from "@bmesh/base-ui";
import { selectionColumn, useGridApi } from "@bmesh/react";
import "./styles";
import * as f from "./fixtures";
import { ExampleShell, GridFrame } from "./example-shell";

/** The finished grid: `<DataGrid>` of `@bmesh/base-ui` on the themes. The default route ("/"). */
export const BatteriesExample = () => {
  const [adapter] = useState(() => f.makeAdapter({ rows: f.sampleRows, columns: f.columns }));
  const api = useGridApi<f.Row>({ adapter, getRowId: f.getRowId, columns: [selectionColumn()] });
  f.useDevGlobals(api, adapter); // test scaffolding

  return (
    <ExampleShell
      title="bmesh — batteries-included"
      toolbarExtras={<BMeshExportMenu api={api} fileName="rows" />}
    >
      <GridFrame>
        <DataGrid api={api} aria-label="Accounts" bulkActions={f.batteryBulkActions} />
      </GridFrame>
    </ExampleShell>
  );
};
