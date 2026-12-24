/** Page of bmesh-flat-anchor.spec.ts: a flat list whose rows a colleague changes with live patches. */
import { createRoot } from "react-dom/client";
import { InMemoryAdapter, type ColumnDef, type GridApi, type LivePatch } from "@bmesh/core";
import { BMesh, useGridApi } from "@bmesh/react";
import "@bmesh/react/styles.css";
import "@bmesh/themes/tokens.css";
import "@bmesh/themes/light.css";
import "@bmesh/themes/density-compact.css";

interface Row {
  readonly id: string;
  readonly text: string;
}
export interface AnchorPage {
  api: GridApi<Row>;
  /** Rows that a colleague adds before the first one, in one push. */
  insert(count: number): void;
  /** Where a row is painted, from the top of the viewport; undefined when it is not drawn. */
  placeOf(id: string): number | undefined;
}

const params = new URLSearchParams(window.location.search);
document.documentElement.dir = params.get("dir") === "rtl" ? "rtl" : "ltr";
const getRowId = (row: Row): string => row.id;
const columns: ColumnDef<Row>[] = ["a", "b", "c", "d"].map((id) => ({
  id,
  field: "text",
  type: "string",
  width: 200,
}));
let rows: Row[] = Array.from({ length: Number(params.get("rows") ?? 300) }, (_, i) => ({
  id: `r${i}`,
  text: `row ${i}`,
}));
const memory = new InMemoryAdapter<Row>({ rows, columns, getRowId });
let tell: ((patches: readonly LivePatch<Row>[]) => void) | undefined;
const adapter = {
  capabilities: { ...memory.capabilities, liveUpdates: true },
  columns: memory.columns,
  getRows: memory.getRows.bind(memory),
  subscribe(observer: { onPatches?: (patches: readonly LivePatch<Row>[]) => void }) {
    tell = (patches) => observer.onPatches?.(patches);
    return () => (tell = undefined);
  },
};
let added = 0;
const insert = (count: number): void => {
  const patches = Array.from({ length: count }, (): LivePatch<Row> => {
    const row = { id: `n${(added += 1)}`, text: "new" };
    rows = [row, ...rows];
    return { kind: "row-insert", rowId: row.id, row, index: 0 };
  });
  memory.setData(rows);
  tell?.(patches);
};
const placeOf = (id: string): number | undefined => {
  const row = document.querySelector(`.bmesh-viewport [data-bmesh-row-id="${id}"]`);
  const box = document.querySelector(".bmesh-viewport")!.getBoundingClientRect();
  return row ? row.getBoundingClientRect().top - box.top : undefined;
};

const App = () => {
  const api = useGridApi<Row>({
    adapter: adapter as never,
    getRowId,
    rowHeight: 32,
    maxRowsPerRequest: 100,
  });
  (window as unknown as { anchor: AnchorPage }).anchor = { api, insert, placeOf };
  return <BMesh api={api} />;
};

const app = document.getElementById("app")!;
app.dataset.bmeshTheme = "light";
app.dataset.bmeshDensity = "compact";
createRoot(app).render(<App />);
