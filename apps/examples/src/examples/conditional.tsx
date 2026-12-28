import { useEffect, useState } from "react";
import { BMesh, useGridApi } from "@bmesh/react";
import "./styles";
import {
  columnOverlays,
  columns,
  getRowId,
  makeAdapter,
  rowClassRules,
  sampleRows,
  type Row,
  confirmInPage,
} from "./fixtures";
import { ExampleShell, GridFrame } from "./example-shell";

/**
 * Conditional: cell/row conditional formatting via `cellClassRules` / `rowClassRules` / `cellStyle`.
 * `rowClassRules` tones `status === "hold"` rows danger; the column overlays tone negative amounts
 * and low scores. Tone classes live in conditional.css (imported by ./styles).
 */
export const ConditionalExample = () => {
  const [adapter] = useState(() => makeAdapter({ rows: sampleRows, columns }));
  const api = useGridApi<Row>({ adapter, getRowId, rowClassRules });

  useEffect(() => {
    api.setColumnOverlays(columnOverlays as never);
  }, [api]);

  return (
    <ExampleShell title="bmesh — conditional formatting">
      <GridFrame>
        <BMesh aria-label="Accounts" requestConfirm={confirmInPage} api={api} />
      </GridFrame>
    </ExampleShell>
  );
};
