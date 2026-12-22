/** Page of bmesh-cell-clip.spec.ts: plain-text columns whose text does or does not fit. */
import { createRoot } from "react-dom/client";
import { InMemoryAdapter, type ColumnDef, type GridApi } from "@bmesh/core";
import { BMesh, useGridApi } from "@bmesh/react";
import "@bmesh/react/styles.css";
import "@bmesh/themes/tokens.css";
import "@bmesh/themes/light.css";
import "@bmesh/themes/density-compact.css";
import "@bmesh/themes/density-comfortable.css";

export interface ClipRow {
  id: string;
  pinned: string;
  start: string;
  end: string;
  center: string;
  gap1: string;
  gap2: string;
  gap3: string;
}

export interface ClipPage {
  api: GridApi<ClipRow>;
  setText(text: string): void;
}

const params = new URLSearchParams(window.location.search);
document.documentElement.dir = params.get("dir") === "rtl" ? "rtl" : "ltr";
document.body.dataset.red = params.get("red") ?? "start";

const makeRows = (text: string): ClipRow[] =>
  Array.from({ length: 40 }, (_, i) => ({
    id: String(i),
    pinned: text,
    start: text,
    end: text,
    center: text,
    gap1: "a",
    gap2: "b",
    gap3: "c",
  }));

const ids = ["pinned", "gap1", "start", "gap2", "end", "gap3", "center"] as const;
/** `mixed=1`: "gap2" and "gap3" have a renderer, so React, not the row writer, owns their panes' cells. */
const overlays =
  params.get("mixed") === "1"
    ? (["gap2", "gap3"] as const).map((id) => ({
        id,
        renderCell: ({ row }: { row: ClipRow }) => <b>{row[id]}</b>,
      }))
    : [];
const columns: ColumnDef<ClipRow>[] = ids.map((id) => ({
  id,
  field: id,
  type: "string",
  width: 100,
}));
const adapter = new InMemoryAdapter<ClipRow>({
  rows: makeRows(params.get("text") ?? "short"),
  columns,
  getRowId: (row) => row.id,
});
const getRowId = (row: ClipRow): string => row.id;

const App = () => {
  const api = useGridApi<ClipRow>({
    adapter,
    getRowId,
    rowHeight: 32,
    columns: overlays,
    initialState: {
      version: 3,
      columns: { order: [...ids], widths: {}, hidden: [], pinned: { pinned: "start" } },
      sort: [],
      expandedGroups: [],
      expandedDetail: [],
      selection: { kind: "explicit", rowIds: [] },
    },
  });
  (window as unknown as { clip: ClipPage }).clip = {
    api,
    setText: (text) => void adapter.setData(makeRows(text)),
  };
  return <BMesh api={api} />;
};

const app = document.getElementById("app")!;
app.dataset.bmeshTheme = "light";
app.dataset.bmeshDensity = "compact";
createRoot(app).render(<App />);
