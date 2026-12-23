import { useEffect, useRef, useState } from "react";
import { createCallbackAdapter, createLatencyAdapter } from "@bmesh/adapter-kit";
import {
  blockExport,
  InMemoryAdapter,
  scopedSelection,
  type ColumnDef,
  type CopyCellsResult,
  type ExportDataOptions,
} from "@bmesh/core";
import { BMesh, cellCopy, downloadBlob, useGridApi } from "@bmesh/react";
import "./styles";
import { ExampleShell, GridFrame } from "./example-shell";

/**
 * `output`: what goes on into a spreadsheet. The server only answers `getRows` (no `exportRows`), slowly,
 * so the grid reads the file in blocks: with progress, a button that stops it, and the values as they are
 * stored. Ctrl+C copies the cell range the same way, also over rows that were never on screen; the text
 * field below takes the paste.
 */
interface Payment {
  id: string;
  payee: string;
  /** A decimal string: never rounded on its way. */
  amount: string;
  currency: string;
  status: "open" | "matched";
  booked: string;
}

const PAYEES = ["Acme Ltd", "=SUM(A1:A9)", 'The "Old" Mill', "Müller & Söhne", "-Nord, Süd-"];
const rows: Payment[] = Array.from({ length: 12_000 }, (_, i) => ({
  id: `PAY-${String(i + 1).padStart(5, "0")}`,
  payee: PAYEES[i % PAYEES.length]!,
  amount: `${i % 3 === 0 ? "-" : ""}${1_000 + i}.${String((i * 7) % 100).padStart(2, "0")}`,
  currency: ["GBP", "EUR", "USD"][i % 3]!,
  status: i % 4 === 0 ? "open" : "matched",
  booked: `2026-0${1 + (i % 9)}-${String(1 + (i % 28)).padStart(2, "0")}`,
}));

const columns: ColumnDef<Payment>[] = [
  { id: "id", field: "id", type: "string", header: "Reference", width: 130 },
  { id: "payee", field: "payee", type: "string", header: "Payee", width: 200 },
  { id: "amount", field: "amount", type: "currency", header: "Amount", width: 130 },
  { id: "currency", field: "currency", type: "string", header: "Currency", width: 100 },
  { id: "status", field: "status", type: "enum", values: ["open", "matched"], header: "Status" },
  { id: "booked", field: "booked", type: "string", header: "Booked", width: 130 },
];
const overlays = [{ id: "status", enumLabels: { open: "To do", matched: "Matched" } }];
const getRowId = (row: Payment): string => row.id;

const makeAdapter = () => {
  const server = new InMemoryAdapter<Payment>({ rows, columns, getRowId });
  return createLatencyAdapter(
    createCallbackAdapter<Payment>({
      columns,
      capabilities: { ...server.capabilities, exportFormats: [], liveUpdates: false },
      getRows: (query, ctx) => server.getRows(query, ctx),
    }),
    { baseMs: 60, jitterMs: 20 },
  );
};

const SAID: Record<CopyCellsResult["outcome"], (result: CopyCellsResult) => string> = {
  copied: ({ cells }) => `Copied ${cells.toLocaleString("en-GB")} cells`,
  blocked: () => "Copy was blocked by the browser",
  refused: () => "Copy up to 5,000 rows at a time",
  empty: () => "Select a cell first",
  failed: ({ error }) => `Nothing was copied: ${error?.message ?? ""}`,
  aborted: () => "Copy stopped",
};

export const OutputExample = () => {
  const [adapter] = useState(makeAdapter);
  const [said, setSaid] = useState("Nothing yet");
  const [options] = useState(() => ({
    selection: scopedSelection(),
    exporter: blockExport({ blockSize: 500 }),
    copier: cellCopy({ onCopy: (result) => setSaid(SAID[result.outcome](result)) }),
  }));
  const api = useGridApi<Payment>({ adapter, getRowId, columns: overlays, ...options });
  const [progress, setProgress] = useState<{ exported: number; total?: number }>();
  const running = useRef<AbortController>(undefined);

  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const page = window as unknown as { gridApi?: unknown };
    page.gridApi = api;
    return () => void delete page.gridApi;
  }, [api]);

  const exportRows = async (scope: NonNullable<ExportDataOptions<Payment>["scope"]>) => {
    const abort = new AbortController();
    running.current = abort;
    setProgress({ exported: 0 });
    const result = await api.exportData({
      format: "csv",
      scope,
      // A sheet reads the file as UTF-8 only with the mark.
      csv: { bom: true },
      signal: abort.signal,
      onProgress: setProgress,
    });
    setProgress(undefined);
    if (!result.ok) return setSaid(`No file: ${result.error.message}`);
    const { content, rowCount } = result.value;
    if (content === undefined) return setSaid("The server makes the file");
    downloadBlob(content, "payments.csv", "text/csv;charset=utf-8");
    setSaid(`Exported ${rowCount?.toLocaleString("en-GB")} rows`);
  };

  const isBusy = progress !== undefined;
  return (
    <ExampleShell
      title="bmesh — export and copy real values"
      toolbarExtras={
        <>
          <button type="button" disabled={isBusy} onClick={() => void exportRows("all-filtered")}>
            Export all
          </button>
          <button type="button" disabled={isBusy} onClick={() => void exportRows("selection")}>
            Export selected
          </button>
          <button type="button" disabled={!isBusy} onClick={() => running.current?.abort()}>
            Stop
          </button>
          <progress
            aria-label="Export"
            value={isBusy ? progress.exported : 0}
            max={progress?.total ?? rows.length}
          />
          <output data-testid="said">{said}</output>
        </>
      }
    >
      <GridFrame style={{ height: "60vh" }}>
        <BMesh api={api} aria-label="Payments" />
      </GridFrame>
      <label style={{ display: "block", padding: 12 }}>
        Paste here
        <textarea rows={5} style={{ display: "block", inlineSize: "100%" }} />
      </label>
    </ExampleShell>
  );
};
