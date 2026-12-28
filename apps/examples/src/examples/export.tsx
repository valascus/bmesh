import { useCallback, useEffect, useRef, useState } from "react";
import { BMeshExportMenu } from "@bmesh/base-ui";
import { BMesh, downloadBlob, printGrid, useGridApi } from "@bmesh/react";
import "./styles";
import {
  dataColumns,
  getRowId,
  installDevGlobals,
  makeAdapter,
  sampleRows,
  type Row,
} from "./fixtures";
import { ExampleShell, GridFrame } from "./example-shell";

/**
 * Export + print: the base-ui `BMeshExportMenu` (CSV + Print, no Excel item since the examples app
 * does not depend on the optional `@bmesh/export-excel` package) plus two bare test hooks. The
 * "export-csv" button mirrors the resulting CSV into a hidden `<pre data-testid="export-output">`
 * so bmesh-export.spec can assert the RFC-4180 content (full filtered set, CRLF, quoting) without
 * intercepting a real download. The "print-grid" button drives the idempotent `printGrid(api)`
 * devirtualize→print→restore flow. Uses the data-only columns (no actions column) for a clean grid.
 */
export const ExportExample = () => {
  const [adapter] = useState(() => makeAdapter({ rows: sampleRows, columns: dataColumns }));
  const rowsRef = useRef<readonly Row[]>(sampleRows);
  const api = useGridApi<Row>({ adapter, getRowId });
  const [csvOutput, setCsvOutput] = useState("");

  useEffect(() => {
    if (!import.meta.env.DEV) return;
    return installDevGlobals(api, adapter, rowsRef);
  }, [api, adapter]);

  const handleExportCsv = useCallback(async () => {
    const result = await api.exportData({ format: "csv", scope: "all-filtered" });
    if (result.ok && typeof result.value.content === "string") {
      setCsvOutput(result.value.content);
      downloadBlob(result.value.content, "export.csv", "text/csv;charset=utf-8");
    }
  }, [api]);

  const handlePrint = useCallback(() => {
    printGrid(api);
  }, [api]);

  return (
    <ExampleShell
      title="bmesh — export & print"
      toolbarExtras={
        <>
          <BMeshExportMenu api={api} fileName="rows" />
          <button type="button" data-testid="export-csv" onClick={() => void handleExportCsv()}>
            Export CSV
          </button>
          <button type="button" data-testid="print-grid" onClick={handlePrint}>
            Print
          </button>
        </>
      }
    >
      <GridFrame>
        <BMesh aria-label="Accounts" api={api} />
      </GridFrame>
      <pre
        data-testid="export-output"
        style={{
          position: "absolute",
          width: 1,
          height: 1,
          margin: -1,
          padding: 0,
          overflow: "hidden",
          clip: "rect(0 0 0 0)",
          whiteSpace: "nowrap",
          border: 0,
        }}
      >
        {csvOutput}
      </pre>
    </ExampleShell>
  );
};
