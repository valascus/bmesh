import { useEffect, useRef, useState } from "react";
import { BGridColumnHeaderControls } from "@bgrid/base-ui";
import { InMemoryAdapter, type ColumnDef, type GridApi } from "@bgrid/core";
import { BGrid, type ColumnHeaderSlotContext, useGridApi } from "@bgrid/react";
import "@bgrid/react/styles.css";

interface Row {
  id: string;
  account: string;
  amount: number;
  status: "ok" | "review" | "hold";
  region: "amer" | "emea" | "apac";
  owner: string;
  score: number;
  segment: "enterprise" | "midmarket" | "smb";
  updatedAt: string;
}

const rowCount = 100_000;

const getRowId = (row: Row): string => row.id;

const initialRows: Row[] = Array.from({ length: rowCount }, (_, index) => ({
  id: String(index),
  account: `Account ${index.toString().padStart(6, "0")}`,
  amount: index + 0.5,
  status: index % 17 === 0 ? "hold" : index % 7 === 0 ? "review" : "ok",
  region: index % 3 === 0 ? "amer" : index % 3 === 1 ? "emea" : "apac",
  owner: `Owner ${index % 97}`,
  score: (index * 13) % 100,
  segment: index % 5 === 0 ? "enterprise" : index % 2 === 0 ? "midmarket" : "smb",
  updatedAt: `2026-05-${String((index % 28) + 1).padStart(2, "0")}`,
}));

const columns: ColumnDef<Row>[] = [
  { id: "id", field: "id", type: "string", header: "ID", width: 96, pinned: "start" },
  { id: "account", field: "account", type: "string", header: "Account", width: 280 },
  {
    id: "amount",
    field: "amount",
    type: "currency",
    currency: "USD",
    header: "Amount",
    width: 140,
  },
  { id: "region", field: "region", type: "enum", values: ["amer", "emea", "apac"], width: 180 },
  { id: "owner", field: "owner", type: "string", header: "Owner", width: 240 },
  { id: "score", field: "score", type: "number", header: "Score", width: 160 },
  {
    id: "segment",
    field: "segment",
    type: "enum",
    values: ["enterprise", "midmarket", "smb"],
    width: 240,
  },
  { id: "updatedAt", field: "updatedAt", type: "string", header: "Updated", width: 220 },
  {
    id: "status",
    field: "status",
    type: "enum",
    values: ["ok", "review", "hold"],
    header: "Status",
    width: 120,
    pinned: "end",
  },
];

const replaceRow = (rows: readonly Row[], rowId: string, fieldUpdates: Partial<Row>): Row[] => {
  const next = rows.slice();
  const index = next.findIndex((row) => row.id === rowId);
  if (index === -1) throw new Error(`patchRow: row ${rowId} not found`);
  const current = next[index];
  if (!current) throw new Error(`patchRow: row ${rowId} not found`);
  next[index] = { ...current, ...fieldUpdates };
  return next;
};

declare global {
  interface Window {
    gridApi?: GridApi<Row>;
    adapter?: InMemoryAdapter<Row>;
    patchRow?: (rowId: string, fieldUpdates: Partial<Row>) => void;
  }
}

export const BasicExample = () => {
  const [adapter] = useState(
    () =>
      new InMemoryAdapter<Row>({
        rows: initialRows,
        columns,
        getRowId,
      }),
  );
  const rowsRef = useRef<readonly Row[]>(initialRows);
  const api = useGridApi<Row>({ adapter, getRowId });

  useEffect(() => {
    if (!import.meta.env.DEV) return;
    window.gridApi = api;
    window.adapter = adapter;
    window.patchRow = (rowId, fieldUpdates) => {
      const next = replaceRow(rowsRef.current, rowId, fieldUpdates);
      rowsRef.current = next;
      adapter.setData(next);
    };

    return () => {
      if (window.gridApi === api) delete window.gridApi;
      if (window.adapter === adapter) delete window.adapter;
      delete window.patchRow;
    };
  }, [api, adapter]);

  return (
    <div
      className="examples-shell"
      style={{ height: "100vh", display: "grid", gridTemplateRows: "auto minmax(0, 1fr)" }}
    >
      <div className="examples-toolbar" style={{ display: "flex", alignItems: "center", gap: 12 }}>
        <h1>bgrid examples</h1>
        <button
          type="button"
          onClick={() => {
            const visibleIds = api.getSnapshot().rowIdByIndex;
            const rowId = visibleIds[Math.floor(Math.random() * visibleIds.length)];
            if (rowId === undefined) return;
            const current = rowsRef.current.find((row) => row.id === rowId);
            if (!current) return;
            const next = replaceRow(rowsRef.current, current.id, {
              amount: Math.round((current.amount + 1) * 100) / 100,
            });
            rowsRef.current = next;
            adapter.setData(next);
          }}
        >
          Patch random cell
        </button>
      </div>
      <BGrid
        api={api}
        renderColumnHeaderControls={(context: ColumnHeaderSlotContext<Row>) => (
          <BGridColumnHeaderControls context={context} />
        )}
      />
    </div>
  );
};
