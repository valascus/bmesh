/** Page of bmesh-column-groups-review.spec.ts: groups that come and go, a sticky header, a shadow root. */
import { useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { BMeshColumnHeaderControls } from "@bmesh/base-ui";
import { InMemoryAdapter, type ColumnDef, type GridApi } from "@bmesh/core";
import { CellEditing, useCellEditing } from "@bmesh/editing/react";
import {
  BMesh,
  columnGroups,
  selectionColumn,
  useGridApi,
  type ColumnHeaderSlotContext,
  type ReactColumnGroup,
} from "@bmesh/react";
import structure from "../../../../packages/react/src/styles.css?inline";
import tokens from "../../../../packages/themes/src/tokens.css?inline";
import light from "../../../../packages/themes/src/light.css?inline";
import dark from "../../../../packages/themes/src/dark.css?inline";
import print from "../../../../packages/themes/src/print.css?inline";
import editingCss from "../../../../packages/editing/src/styles.css?inline";

export type ReviewRow = Record<string, string>;
export interface GroupsPage {
  api: GridApi<ReviewRow>;
  setGroups(groups: readonly ReactColumnGroup[] | undefined): void;
  /** What was sent, as `row field value`. */
  sent: string[];
}

const params = new URLSearchParams(window.location.search);
const count = Number(params.get("columns") ?? 12);
const size = Number(params.get("size") ?? 3);
const width = Number(params.get("width") ?? 120);
const page = window as unknown as { review: GroupsPage };

const ids = Array.from({ length: count }, (_, i) => `c${i}`);
const columns: ColumnDef<ReviewRow>[] = ids.map((id) => ({
  id,
  field: id,
  type: "string",
  header: `Column ${id}`,
  width,
  editable: true,
}));
const rows = Array.from({ length: Number(params.get("rows") ?? 60) }, (_, i) =>
  Object.fromEntries(ids.map((id) => [id, `${id} ${i}`])),
);
const getRowId = (row: ReviewRow): string => row.c0!.replace("c0 ", "r");

/** `c0` has no group; each `size` columns after it have one. */
const allGroups: ReactColumnGroup[] = [];
for (let i = 1; i < count; i += size) {
  allGroups.push({
    id: `g${allGroups.length}`,
    header: `Group ${allGroups.length}`,
    columns: ids.slice(i, i + size),
  });
}

const controls = (context: ColumnHeaderSlotContext<ReviewRow>) => (
  <BMeshColumnHeaderControls context={context} />
);

const overlays = [
  ...(params.has("tick") ? [selectionColumn()] : []),
  ...(params.has("actions")
    ? [
        {
          id: "acts",
          type: "actions" as const,
          header: "Acts",
          width: 100,
          pinned: params.get("actions") as "start" | "end",
          actions: [{ id: "a", label: "Act", scope: "row" as const, onClick: () => {} }],
        },
      ]
    : []),
];

const Page = () => {
  const [adapter] = useState(() => new InMemoryAdapter<ReviewRow>({ rows, columns, getRowId }));
  const [groups, setGroups] = useState<readonly ReactColumnGroup[] | undefined>(
    params.get("groups") === "off" ? undefined : allGroups,
  );
  const editing = useCellEditing<ReviewRow>({
    onCellEdit: async ({ rowId, field, value }) => {
      page.review.sent.push(`${rowId} ${field} ${String(value)}`);
    },
  });
  const pinned = Object.fromEntries(
    (params.get("pin") ?? "")
      .split(",")
      .filter(Boolean)
      .map((each) => each.split(":") as [string, "start" | "end"]),
  );
  const api = useGridApi<ReviewRow>({
    adapter,
    getRowId,
    columns: overlays,
    initialState: { columns: { pinned } },
    columnGroups: groups && columnGroups(groups),
    editing,
  });
  page.review = {
    api,
    setGroups: (next) => flushSync(() => setGroups(next)),
    sent: page.review?.sent ?? [],
  };
  return (
    <BMesh
      api={api}
      aria-label="Review"
      renderColumnHeaderControls={controls}
      style={params.has("auto") ? {} : { height: 420, width: "100%" }}
      overlay={<CellEditing session={editing} />}
    />
  );
};
export { allGroups };
(window as unknown as { allGroups: unknown }).allGroups = allGroups;

const host = document.getElementById("app")!;
const css = [structure, tokens, light, dark, print, editingCss].join("\n");
let root: HTMLElement = host;
if (params.has("shadow")) {
  const shadow = host.attachShadow({ mode: "open" });
  shadow.innerHTML = `<style>${css}</style><div></div>`;
  root = shadow.querySelector("div")!;
} else {
  const style = document.createElement("style");
  style.textContent = css;
  document.head.append(style);
}
root.setAttribute("data-bmesh-theme", params.get("theme") ?? "light");
createRoot(root).render(<Page />);
