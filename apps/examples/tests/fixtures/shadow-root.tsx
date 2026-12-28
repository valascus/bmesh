/**
 * Page of bmesh-shadow-root.spec.ts: one grid with all that asks where the focus is, in the page itself or, with
 * `?root=open` or `?root=closed`, in a shadow root; with `&nested` that one is in another.
 */
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { DataGrid } from "@bmesh/base-ui";
import { InMemoryAdapter, type ColumnDef, type GridApi, type RowAction } from "@bmesh/core";
import { CellEditing, useCellEditing } from "@bmesh/editing/react";
import { cellCopy, selectionColumn, useGridApi } from "@bmesh/react";
import structure from "../../../../packages/react/src/styles.css?inline";
import tokens from "../../../../packages/themes/src/tokens.css?inline";
import light from "../../../../packages/themes/src/light.css?inline";
import dark from "../../../../packages/themes/src/dark.css?inline";
import editingCss from "../../../../packages/editing/src/styles.css?inline";

const params = new URLSearchParams(window.location.search);

type Row = Record<"id" | "a" | "b" | "c", string>;
export interface ShadowPage {
  api: GridApi<Row>;
  /** What was sent, as `row field value`, and which action ran on which row. */
  log: string[];
  remove(id: string): void;
  /** The root that the grid is in. A closed one is found nowhere else. */
  root: Document | ShadowRoot;
}
const page = ((window as unknown as { shadowPage: Partial<ShadowPage> }).shadowPage = {
  log: [],
}) as unknown as ShadowPage;

const act =
  (name: string) =>
  (row: Row): void =>
    void page.log.push(`${name} ${row.id}`);
const actions: RowAction<Row>[] = [
  { id: "open", label: "Open", scope: "row", onClick: act("open") },
  { id: "drop", label: "Drop", scope: "row", requiresConfirm: true, onClick: act("drop") },
];
const text = (id: "id" | "a" | "b" | "c", editable = true): ColumnDef<Row> => ({
  id,
  field: id,
  type: "string",
  header: `Column ${id}`,
  width: 130,
  editable,
});
const columns: ColumnDef<Row>[] = [
  text("id", false),
  text("a"),
  text("b"),
  text("c"),
  { id: "acts", type: "actions", header: "Acts", width: 90, actions },
];
const getRowId = (row: Row): string => row.id;

const Page = ({ container }: { container: HTMLElement }) => {
  const [adapter] = useState(() => {
    let rows = Array.from({ length: 200 }, (_, i): Row => ({
      id: `r${i}`,
      a: `a ${i}`,
      b: `b ${i}`,
      c: `c ${i}`,
    }));
    page.remove = (id) => adapterOf.setData((rows = rows.filter((row) => row.id !== id)));
    const adapterOf = new InMemoryAdapter<Row>({ rows, columns, getRowId });
    return adapterOf;
  });
  const [copier] = useState(() => cellCopy());
  const editing = useCellEditing<Row>({
    onCellEdit: async ({ rowId, field, value }) =>
      void page.log.push(`${rowId} ${field} ${String(value)}`),
  });
  const api = useGridApi<Row>({
    adapter,
    getRowId,
    columns: [selectionColumn()],
    detailRows: params.has("detail"),
    ...(params.has("plain") ? {} : { copier }),
    portalContainer: container,
    editing,
  });
  page.api = api;
  return (
    <div style={{ width: 760, height: 420, display: "grid" }}>
      <DataGrid<Row>
        api={api}
        aria-label="Items"
        actionsDisplayMax={0}
        {...(params.has("detail") && {
          renderDetail: () => (
            <p>
              <input id="inside" aria-label="inside" />
            </p>
          ),
        })}
        overlay={<CellEditing session={editing} />}
      />
    </div>
  );
};

const css = [structure, tokens, light, dark, editingCss].join("\n");
let host = document.getElementById("app")!;
if (params.has("nested")) {
  host = host.attachShadow({ mode: "open" }).appendChild(document.createElement("section"));
}
const mode = params.get("root") as ShadowRootMode | null;
if (params.has("dir")) document.documentElement.dir = params.get("dir")!;
page.root = mode ? host.attachShadow({ mode }) : document;
const top = mode ? (page.root as ShadowRoot) : host;
top.innerHTML = `<style>${css}</style><main><div></div><aside></aside></main>`;
top.querySelector("main")!.setAttribute("data-bmesh-theme", "light");
createRoot(top.querySelector("main > div")!).render(
  <Page container={top.querySelector("aside")!} />,
);
