/**
 * Page of bmesh-shadow-root-review.spec.ts: a grid in the page or, with `?root=open|closed`, in a shadow root whose
 * host has room of its own around the grid, or scrolls it (`&scroll`). `&portal`: the React root is outside.
 * `&moved`: the element of the grid is put into the shadow root after it was drawn.
 */
import { useState } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { ActionsCell, BMesh, cellCopy, useGridApi } from "@bmesh/react";
import { InMemoryAdapter, type ColumnDef, type GridApi, type RowAction } from "@bmesh/core";
import { CellEditing, useCellEditing } from "@bmesh/editing/react";
import structure from "../../../../packages/react/src/styles.css?inline";
import tokens from "../../../../packages/themes/src/tokens.css?inline";
import light from "../../../../packages/themes/src/light.css?inline";
import editingCss from "../../../../packages/editing/src/styles.css?inline";

type Row = Record<"id" | "a" | "b" | "c", string>;
export interface ReviewPage {
  api: GridApi<Row>;
  log: string[];
  root: Document | ShadowRoot;
}
const params = new URLSearchParams(window.location.search);
const page = ((window as unknown as { reviewPage: Partial<ReviewPage> }).reviewPage = {
  log: [],
}) as unknown as ReviewPage;
/** `&card=<id>`: the actions of this row outside of the grid. */
const card = params.get("card") ?? "";
const getRowId = (row: Row): string => row.id;
const columns: ColumnDef<Row>[] = (["id", "a", "b", "c"] as const).map((id) => ({
  id,
  field: id,
  type: "string",
  header: `Column ${id}`,
  width: 130,
  editable: id !== "id",
  ...(id === "c" && { truncate: true }),
}));
const rows = Array.from({ length: 200 }, (_, i): Row => ({
  id: `r${i}`,
  a: `a ${i}`,
  b: `b ${i}`,
  c: `c ${i} with a text that does not fit into its cell at all`,
}));
const outside: RowAction<Row>[] = [
  {
    id: "drop",
    label: "Drop",
    scope: "row",
    requiresConfirm: true,
    onClick: (row) => void page.log.push(`drop ${row.id}`),
  },
];

const Page = () => {
  const [adapter] = useState(() => new InMemoryAdapter<Row>({ rows, columns, getRowId }));
  const [copier] = useState(() =>
    cellCopy({ onCopy: ({ outcome, cells }) => void page.log.push(`${outcome} ${cells}`) }),
  );
  const editing = useCellEditing<Row>({
    onCellEdit: async ({ rowId, field, value }) => {
      if (value === "bad") throw new Error("Not this one");
      page.log.push(`${rowId} ${field} ${String(value)}`);
    },
  });
  const api = useGridApi<Row>({ adapter, getRowId, copier, editing });
  page.api = api;
  return (
    <>
      <p id="text">Some words</p>
      <div style={{ width: 560, height: 300, display: "grid" }}>
        <BMesh<Row> api={api} aria-label="Items" overlay={<CellEditing session={editing} />} />
      </div>
      {params.has("card") && (
        <div id="card">
          <ActionsCell<Row>
            api={api}
            row={{ ...rows[0]!, id: card }}
            rowId={card}
            actions={outside}
            displayMax={0}
            requestConfirm={async () => {
              const at = page.root.activeElement;
              const isTrigger = at?.matches(".bmesh-actions-kebab");
              page.log.push(`asked at ${isTrigger ? "the button" : (at?.tagName ?? "nothing")}`);
              await new Promise((done) => setTimeout(done, 50));
              return true;
            }}
          />
        </div>
      )}
      {params.has("scroll") && <div style={{ height: 900 }} />}
    </>
  );
};

const css = [structure, tokens, light, editingCss].join("\n");
const host = document.getElementById("app")!;
host.style.cssText = `display: block; box-sizing: border-box; padding: 0 0 120px; ${
  params.has("scroll") ? "height: 400px; padding: 0; overflow: auto;" : ""
}`;
const mode = params.get("root") as ShadowRootMode | null;
const root = mode ? host.attachShadow({ mode }) : undefined;
page.root = root ?? document;
const top = root ?? host;
top.innerHTML = `<style>${css}</style>`;
const main = document.createElement("main");
main.setAttribute("data-bmesh-theme", "light");
if (params.has("moved")) {
  document.body.append(main);
  createRoot(main).render(<Page />);
  const wait = (): void => {
    if (!main.querySelector('[data-bmesh-row-id="r3"]')) return void setTimeout(wait, 20);
    setTimeout(() => top.append(main), 100);
  };
  wait();
} else {
  top.append(main);
  if (params.has("portal")) {
    const outsideRoot = document.body.appendChild(document.createElement("div"));
    createRoot(outsideRoot).render(createPortal(<Page />, main));
  } else createRoot(main).render(<Page />);
}
