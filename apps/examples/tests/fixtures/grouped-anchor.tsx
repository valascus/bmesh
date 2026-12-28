/** Page of bmesh-grouped-anchor.spec.ts: a grouped list that a colleague changes, read again with a refresh. */
import { createRoot } from "react-dom/client";
import { InMemoryAdapter, type ColumnDef, type GridApi } from "@bmesh/core";
import { BMesh, useGridApi } from "@bmesh/react";
import "@bmesh/react/styles.css";
import "@bmesh/themes/tokens.css";
import "@bmesh/themes/light.css";
import "@bmesh/themes/density-compact.css";

interface Row {
  readonly id: string;
  readonly team: string;
}
export interface GroupedAnchorPage {
  api: GridApi<Row>;
  /** Takes `count` rows from `from` out of the list and puts them before the row `to`, in its group. */
  move(from: string, count: number, to: string): void;
  /** Where a row is painted, from the top of the viewport; undefined when it is not drawn. */
  placeOf(id: string): number | undefined;
}

const params = new URLSearchParams(window.location.search);
const getRowId = (row: Row): string => row.id;
const columns: ColumnDef<Row>[] = [
  { id: "id", field: "id", type: "string", width: 200 },
  { id: "team", field: "team", type: "string", width: 200 },
];
let rows: Row[] = (params.get("sizes") ?? "100,100,100")
  .split(",")
  .flatMap((size, t) =>
    Array.from({ length: Number(size) }, (_, i) => ({ id: `t${t}-${i}`, team: `t${t}` })),
  );
const memory = new InMemoryAdapter<Row>({ rows, columns, getRowId });

const App = () => {
  const api = useGridApi<Row>({
    adapter: memory,
    getRowId,
    rowHeight: 32,
    maxRowsPerRequest: 100,
    detailRows: true,
    initialState: { groupBy: [{ field: "team" }] },
  });
  const page: GroupedAnchorPage = {
    api,
    move(from, count, to) {
      const at = rows.findIndex(({ id }) => id === from);
      const { team } = rows.find(({ id }) => id === to)!;
      const block = rows.slice(at, at + count).map((row) => ({ ...row, team }));
      const rest = [...rows.slice(0, at), ...rows.slice(at + count)];
      const index = rest.findIndex(({ id }) => id === to);
      rows = [...rest.slice(0, index), ...block, ...rest.slice(index)];
      memory.setData(rows);
      api.refresh();
    },
    placeOf(id) {
      const row = document.querySelector(`.bmesh-viewport [data-bmesh-row-id="${CSS.escape(id)}"]`);
      const box = document.querySelector(".bmesh-viewport")!.getBoundingClientRect();
      return row ? row.getBoundingClientRect().top - box.top : undefined;
    },
  };
  (window as unknown as { anchor: GroupedAnchorPage }).anchor = page;
  return (
    <BMesh api={api} renderDetail={({ row }) => <div style={{ height: 150 }}>{row.id}</div>} />
  );
};

const app = document.getElementById("app")!;
app.dataset.bmeshTheme = "light";
app.dataset.bmeshDensity = "compact";
createRoot(app).render(<App />);
