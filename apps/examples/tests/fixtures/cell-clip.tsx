/** Page of bmesh-cell-clip.spec.ts: plain-text columns whose text does or does not fit. */
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { InMemoryAdapter, type ColumnDef, type GridApi, Sel } from "@bmesh/core";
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
  /** `hold=1`: the rows are not answered before this. */
  release(): void;
  /** Gives the grid another adapter, whose rows hold `text`. */
  swapAdapter(text: string): void;
  /** The cells of rows that do not clip and whose text is not inside them, as laid out now. */
  escaping(): string[];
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
let release = (): void => undefined;
const released =
  params.get("hold") === "1"
    ? new Promise<void>((resolve) => (release = resolve))
    : Promise.resolve();
const makeAdapter = (text: string): InMemoryAdapter<ClipRow> => {
  const made = new InMemoryAdapter<ClipRow>({
    rows: makeRows(text),
    columns,
    getRowId: (row) => row.id,
  });
  if (params.get("hold") === "1") {
    const getRows = made.getRows.bind(made);
    made.getRows = async (...args) => {
      await released;
      return getRows(...args);
    };
  }
  return made;
};
const getRowId = (row: ClipRow): string => row.id;

const escaping = (): string[] => {
  const out: string[] = [];
  for (const cell of document.querySelectorAll<HTMLElement>(
    ".bmesh-viewport [data-bmesh-row-id] [data-bmesh-host-text]",
  )) {
    if (getComputedStyle(cell).overflowX !== "visible") continue;
    const range = document.createRange();
    range.selectNodeContents(cell);
    const [text, box] = [range.getBoundingClientRect(), cell.getBoundingClientRect()];
    const isInside =
      text.left >= box.left &&
      text.right <= box.right &&
      text.top >= box.top &&
      text.bottom <= box.bottom;
    if (!isInside) out.push(`${cell.dataset.bmeshColumnId}: ${cell.textContent}`);
  }
  return out;
};

const App = () => {
  const [adapter, setAdapter] = useState(() => makeAdapter(params.get("text") ?? "short"));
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
      selection: Sel.serialize(Sel.empty({}, [])),
    },
  });
  (window as unknown as { clip: ClipPage }).clip = {
    api,
    setText: (text) => void adapter.setData(makeRows(text)),
    release: () => release(),
    swapAdapter: (text) => setAdapter(makeAdapter(text)),
    escaping,
  };
  return <BMesh api={api} />;
};

const app = document.getElementById("app")!;
app.dataset.bmeshTheme = "light";
app.dataset.bmeshDensity = "compact";
createRoot(app).render(
  params.get("strict") === "1" ? (
    <StrictMode>
      <App />
    </StrictMode>
  ) : (
    <App />
  ),
);
