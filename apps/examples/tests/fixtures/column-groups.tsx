/** Page of bmesh-column-groups.spec.ts: groups that come and go, a sticky header, a shadow root. */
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

export type Row = Record<string, string>;
export interface GroupsPage {
  api: GridApi<Row>;
  setGroups(groups: readonly ReactColumnGroup[] | undefined): void;
  readonly allGroups: readonly ReactColumnGroup[];
  /** What was sent, as `row field value`. */
  sent: string[];
}

const params = new URLSearchParams(window.location.search);
const count = Number(params.get("columns") ?? 12);
const size = Number(params.get("size") ?? 3);
const width = Number(params.get("width") ?? 120);
const page = window as unknown as { groupsPage: GroupsPage };

const ids = Array.from({ length: count }, (_, i) => `c${i}`);
const columns: ColumnDef<Row>[] = ids.map((id) => ({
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
const getRowId = (row: Row): string => row.c0!.replace("c0 ", "r");

/** `c0` has no group; each `size` columns after it have one. */
const allGroups: ReactColumnGroup[] = [];
for (let i = 1; i < count; i += size) {
  allGroups.push({
    id: `g${allGroups.length}`,
    header: `Group ${allGroups.length}`,
    columns: ids.slice(i, i + size),
  });
}

const controls = (context: ColumnHeaderSlotContext<Row>) => (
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

/** `groups=off` starts without the option, `groups=late` with it and no group in it. */
const firstGroups = (): readonly ReactColumnGroup[] | undefined => {
  const how = params.get("groups");
  return how === "off" ? undefined : how === "late" ? [] : allGroups;
};

const Page = () => {
  const [adapter] = useState(() => new InMemoryAdapter<Row>({ rows, columns, getRowId }));
  const [groups, setGroups] = useState(firstGroups);
  const editing = useCellEditing<Row>({
    onCellEdit: async ({ rowId, field, value }) => {
      page.groupsPage.sent.push(`${rowId} ${field} ${String(value)}`);
    },
  });
  const pinned = Object.fromEntries(
    (params.get("pin") ?? "")
      .split(",")
      .filter(Boolean)
      .map((each) => each.split(":") as [string, "start" | "end"]),
  );
  const api = useGridApi<Row>({
    adapter,
    getRowId,
    columns: overlays,
    initialState: { columns: { pinned } },
    columnGroups: groups && columnGroups(groups),
    density: params.has("density") ? { rowHeight: 28, headerHeight: 40 } : undefined,
    editing,
  });
  page.groupsPage = {
    api,
    allGroups,
    setGroups: (next) => flushSync(() => setGroups(next)),
    sent: page.groupsPage?.sent ?? [],
  };
  return (
    <BMesh
      api={api}
      aria-label="Items"
      renderColumnHeaderControls={controls}
      style={params.has("auto") ? {} : { height: 420, width: "100%" }}
      overlay={<CellEditing session={editing} />}
    />
  );
};

const host = document.getElementById("app")!;
const css = [structure, tokens, light, dark, print, editingCss].join("\n");
let root: HTMLElement = host;
if (params.has("shadow")) {
  const shadow = host.attachShadow({ mode: "open" });
  shadow.innerHTML = `<style>${css}</style><section><div></div></section>`;
  root = shadow.querySelector("div")!;
} else {
  const style = document.createElement("style");
  style.textContent = css;
  document.head.append(style);
}
root.setAttribute("data-bmesh-theme", params.get("theme") ?? "light");
createRoot(root).render(<Page />);
