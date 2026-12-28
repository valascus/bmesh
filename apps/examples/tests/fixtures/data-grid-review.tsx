/** Page of bmesh-data-grid-review.spec.ts: a `<DataGrid>` in the detail row of another, with child rows and pins. */
import { useState } from "react";
import { createRoot } from "react-dom/client";
import {
  InMemoryAdapter,
  childRows,
  ok,
  type BulkAction,
  type ColumnDef,
  type GridApi,
  type RowAction,
} from "@bmesh/core";
import {
  BMeshColumnChooser,
  BMeshColumnHeaderControls,
  BMeshConfirmDialog,
  DataGrid,
} from "@bmesh/base-ui";
import { selectionColumn, useConfirmDialogState, useGridApi } from "@bmesh/react";
import "../../src/examples/styles";

interface Row {
  readonly id: string;
  readonly name: string;
  readonly childCount: number;
}
export interface ReviewPage {
  ran: string[];
  /** Takes every row of the outer grid away, at the server. */
  empty: () => void;
  outer: GridApi<Row>;
  inner: GridApi<Row>;
}

const page = ((window as unknown as { review: Partial<ReviewPage> }).review = {
  ran: [],
}) as unknown as ReviewPage;
const getRowId = (row: Row): string => row.id;
const make = (id: string, childCount = 0): Row => ({ id, name: `Name ${id}`, childCount });

/** `?parts`: a toolbar with a popover, and the "+" at the edge of a header. */
const parts = new URLSearchParams(location.search).has("parts");
/** `?ask`: a button of the app's own with its own confirm dialog, outside the grid. */
const ask = new URLSearchParams(location.search).has("ask");

/** A question of the app's own about a grid: it needs no row. */
const Ask = ({ api }: { api: GridApi<Row> }) => {
  const state = useConfirmDialogState(api);
  return (
    <>
      <button
        type="button"
        onClick={() => void state.request({ actionId: "clear", label: "Clear" })}
      >
        Clear all
      </button>
      <BMeshConfirmDialog state={state} />
    </>
  );
};

const Grid = ({ name }: { name: "outer" | "inner" }) => {
  const [adapter] = useState(() => {
    const act = (id: string) => (row: Row) => {
      page.ran.push(`${name} ${id} ${row.id}`);
      if (id === "remove") memory.setData((rows = rows.filter((other) => other.id !== row.id)));
    };
    const actions: RowAction<Row>[] = [
      { id: "open", label: "Open", scope: "row", onClick: act("open") },
      {
        id: "remove",
        label: "Remove",
        scope: "row",
        requiresConfirm: true,
        onClick: act("remove"),
      },
    ];
    const columns: ColumnDef<Row>[] = [
      { id: "name", field: "name", type: "string", header: "Name", width: 160, pinned: "start" },
      { id: "id", field: "id", type: "string", header: "Id", width: 160 },
      { id: "wide", field: "name", type: "string", header: "Wide", width: 500 },
      { id: "actions", type: "actions", header: "Actions", width: 170, pinned: "end", actions },
    ];
    let rows = Array.from({ length: 60 }, (_, i) => make(`${name}${i}`, i === 2 ? 2 : 0));
    const memory = new InMemoryAdapter<Row>({ rows, columns, getRowId });
    if (name === "outer") page.empty = () => memory.setData((rows = []));
    return Object.assign(memory, {
      getChildren: async (id: string) => ok([make(`${id}x1`), make(`${id}x2`)]),
    });
  });
  const [bulkActions] = useState((): BulkAction<Row>[] => [
    {
      id: "drop",
      label: "Drop",
      scope: "bulk",
      requiresConfirm: true,
      onClick: (selection) =>
        void page.ran.push(`${name} drop ${[...selection.include.keys()].join()}`),
    },
  ]);
  const api = useGridApi<Row>({
    adapter: adapter as never,
    getRowId,
    detailRows: true,
    childRows: childRows(),
    columns: [selectionColumn()],
  } as never);
  page[name] = api as never;
  return (
    <div
      data-frame={name}
      style={{ width: 760, height: name === "outer" ? 560 : 260, display: "grid" }}
    >
      {name === "outer" && ask ? <Ask api={api as never} /> : null}
      <DataGrid<Row>
        api={api as never}
        aria-label={name}
        bulkActions={bulkActions}
        {...(parts
          ? {
              toolbar: () => <BMeshColumnChooser api={api as never} />,
              headerMenu: (context) => <BMeshColumnHeaderControls context={context} insert />,
            }
          : {})}
        {...(name === "outer"
          ? {
              detailRowMaxHeight: 400,
              renderDetail: () => (
                <div>
                  <p data-detail="">Detail text</p>
                  <Grid name="inner" />
                </div>
              ),
            }
          : {})}
      />
    </div>
  );
};

const app = document.getElementById("app")!;
app.dataset.bmeshTheme = "light";
app.dataset.bmeshDensity = "compact";
app.dir = new URLSearchParams(location.search).get("dir") ?? "ltr";
createRoot(app).render(<Grid name="outer" />);
