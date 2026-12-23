/** Page of bmesh-editing-held.spec.ts: a live list in which the user saves a row and a colleague adds others. */
import { createRoot } from "react-dom/client";
import {
  editSeamsOf,
  InMemoryAdapter,
  type ColumnDef,
  type GridApi,
  type LivePatch,
} from "@bmesh/core";
import { BMesh, useGridApi } from "@bmesh/react";
import { createEditSession, createEditChannel } from "@bmesh/editing";
import "@bmesh/react/styles.css";
import "@bmesh/themes/tokens.css";
import "@bmesh/themes/light.css";
import "@bmesh/themes/density-compact.css";

interface Row {
  readonly id: string;
  readonly text: string;
}
export interface HeldPage {
  api: GridApi<Row>;
  /** Rows that a colleague adds before the first one, in one push. */
  insert(count: number): void;
  /** Where a row is painted, from the top of the viewport; undefined when it is not drawn. */
  placeOf(id: string): number | undefined;
  /** The user edits a row, and the server moves it to `to`. */
  save(id: string, to: number): Promise<void>;
}

const getRowId = (row: Row): string => row.id;
const columns: ColumnDef<Row>[] = ["a", "b", "c", "d"].map((id) => ({
  id,
  field: "text",
  type: "string",
  width: 200,
  editable: true,
}));
let rows: Row[] = Array.from({ length: 300 }, (_, i) => ({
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

const channel = createEditChannel<Row>();
const connected = channel.connect(adapter as never);
const save = async (api: GridApi<Row>, id: string, to: number): Promise<void> => {
  const session = createEditSession<Row>({
    api,
    channel,
    mode: "cell",
    onCellEdit: async () => {
      const from = rows.findIndex((row) => row.id === id);
      const row = { ...rows[from]!, text: "mine" };
      const rest = rows.filter((each) => each.id !== id);
      rows = [...rest.slice(0, to), row, ...rest.slice(to)];
      memory.setData(rows);
      tell?.([{ kind: "row-move", rowId: id, fromIndex: from, toIndex: to }]);
      return row;
    },
  } as never);
  session.attach();
  editSeamsOf(api).activate(id, "a", "dblclick");
  session.setText("mine");
  await session.commit("enter");
};
const App = () => {
  const api = useGridApi<Row>({
    adapter: connected as never,
    getRowId,
    rowHeight: 32,
    maxRowsPerRequest: 100,
  });
  (window as unknown as { held: HeldPage }).held = {
    api,
    insert,
    placeOf,
    save: (id, to) => save(api, id, to),
  };
  return <BMesh api={api} />;
};

const app = document.getElementById("app")!;
app.dataset.bmeshTheme = "light";
app.dataset.bmeshDensity = "compact";
createRoot(app).render(<App />);
