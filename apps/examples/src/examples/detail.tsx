import { useEffect, useRef, useState } from "react";
import { BMesh, useGridApi } from "@bmesh/react";
import "./styles";
import {
  columns,
  detailSlots,
  getRowId,
  installDevGlobals,
  makeAdapter,
  sampleRows,
  type Row,
  confirmInPage,
} from "./fixtures";
import { ExampleShell, GridFrame } from "./example-shell";

/**
 * Detail: expandable detail rows via `renderDetail`. With detail rows configured the grid root is
 * a treegrid and parent/detail rows carry valid aria-expanded / aria-level. DEV globals exposed for
 * bmesh-detail-rows.spec (which calls `window.gridApi.focusCell`).
 */
export const DetailExample = () => {
  const [adapter] = useState(() => makeAdapter({ rows: sampleRows, columns }));
  const rowsRef = useRef<readonly Row[]>(sampleRows);
  const api = useGridApi<Row>({ adapter, getRowId, detailRows: true });

  useEffect(() => {
    if (!import.meta.env.DEV) return;
    return installDevGlobals(api, adapter, rowsRef);
  }, [api, adapter]);

  return (
    <ExampleShell title="bmesh — detail rows">
      <GridFrame>
        <BMesh aria-label="Accounts" requestConfirm={confirmInPage} {...detailSlots} api={api} />
      </GridFrame>
    </ExampleShell>
  );
};
