// @vitest-environment happy-dom
import {
  createGrid,
  InMemoryAdapter,
  scopedSelection,
  Sel,
  type Adapter,
  type AdapterCapabilities,
  type BulkAction,
  type ColumnDef,
  type GridApi,
  type RowAction,
} from "@bmesh/core";
import { shellMessages } from "@bmesh/core/internal";
import { selectionColumn, unlessRowLocked, useGridApi, type UseGridApiOptions } from "@bmesh/react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stubViewportSize, type ViewportStub } from "../../react/src/hooks/test-viewport";
import { DataGrid, type DataGridProps } from "./data-grid";
import { internalOf } from "./internal-api";

/** What `<DataGrid>` hands to `<BMesh>`; a render of one is a render of the other. */
const grid = vi.hoisted(() => ({ renders: 0, props: {} as Record<string, unknown> }));

vi.mock("@bmesh/react", async (load) => {
  const actual = await load<typeof import("@bmesh/react")>();
  const Real = actual.BMesh as unknown as (props: object) => React.ReactNode;
  const BMesh = (props: Record<string, unknown>) => {
    grid.renders += 1;
    grid.props = props;
    return Real(props);
  };
  return { ...actual, BMesh };
});

interface Row {
  id: string;
  name: string;
  region: string;
  amount: number;
}

const getRowId = (row: Row): string => row.id;
const rows: Row[] = Array.from({ length: 200 }, (_, i) => ({
  id: `r${i}`,
  name: `Name ${i}`,
  region: i % 2 ? "emea" : "amer",
  amount: i,
}));

const ran = vi.fn();
const rowActions: RowAction<Row>[] = [
  { id: "review", label: "Review", scope: "row", onClick: (row) => ran("review", row.id) },
  {
    id: "remove",
    label: "Remove",
    scope: "row",
    requiresConfirm: true,
    onClick: (row) => ran("remove", row.id),
  },
];
const bulkActions: BulkAction<Row>[] = [
  { id: "send", label: "Send", scope: "bulk", onClick: () => ran("send") },
  {
    id: "drop",
    label: "Drop",
    scope: "bulk",
    requiresConfirm: true,
    onClick: (selection) => ran("drop", [...selection.include.keys()]),
  },
];

const columns: ColumnDef<Row>[] = [
  { id: "name", field: "name", type: "string", header: "Name" },
  { id: "region", field: "region", type: "string", header: "Region" },
  { id: "amount", field: "amount", type: "number", header: "Amount" },
  { id: "actions", type: "actions", header: "Actions", actions: rowActions },
];

const settle = (ms = 30) => act(() => new Promise((done) => setTimeout(done, ms)));

let viewport: ViewportStub;
const grids: GridApi<Row>[] = [];
beforeEach(() => {
  viewport = stubViewportSize(320, 900);
  ran.mockClear();
  grid.renders = 0;
});
afterEach(() => {
  cleanup();
  for (const api of grids.splice(0)) api.destroy();
  viewport.restore();
});

const makeAdapter = (
  capabilities?: Partial<AdapterCapabilities>,
  schema: ColumnDef<Row>[] = columns,
): Adapter<Row> =>
  new InMemoryAdapter<Row>({
    rows,
    columns: schema,
    getRowId,
    ...(capabilities ? { capabilities } : {}),
  });

type Extra = Partial<Omit<DataGridProps<Row>, "api">>;

interface MountOptions {
  props?: Extra;
  adapter?: Adapter<Row>;
  groupBy?: boolean;
  label?: string;
  messages?: Record<string, string>;
  options?: Partial<UseGridApiOptions<Row>>;
}

const Page = ({
  adapter,
  groupBy,
  label,
  props,
  messages,
  options,
  onApi,
}: MountOptions & { adapter: Adapter<Row>; onApi: (api: GridApi<Row>) => void }) => {
  const api = useGridApi<Row>({
    adapter,
    getRowId,
    columns: [selectionColumn()],
    ...(messages ? { messages } : {}),
    ...options,
    ...(groupBy ? { initialState: { groupBy: [{ field: "region" }] } as never } : {}),
  });
  onApi(api);
  return (
    <DataGrid
      api={api}
      aria-label={label ?? "Items"}
      bulkActions={bulkActions}
      {...(props as object)}
    />
  );
};

const mount = async (options: MountOptions = {}) => {
  let api!: GridApi<Row>;
  const view = render(
    <Page {...options} adapter={options.adapter ?? makeAdapter()} onApi={(next) => (api = next)} />,
  );
  await settle();
  return { api, view };
};

const $ = (selector: string): HTMLElement | null => document.querySelector(selector);
const $$ = (selector: string): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>(selector),
];
const dialog = () => $("[data-bmesh-confirm-dialog]");
const menu = () => $("[data-bmesh-context-menu]");
const cell = (rowId: string, columnId: string) =>
  $(`[data-bmesh-row-id="${rowId}"] [data-bmesh-column-id="${columnId}"]`)!;
const press = (element: HTMLElement) => act(async () => element.click());
const dialogButton = (name: string) => within(dialog()!).getByRole("button", { name });
const rowButton = (rowId: string, action: string) =>
  $(`[data-bmesh-row-id="${rowId}"] [data-bmesh-action-id="${action}"]`)!;
const openMenu = async (element: HTMLElement) => {
  let prevented = false;
  await act(async () => {
    prevented = !fireEvent.contextMenu(element, { clientX: 10, clientY: 10 });
  });
  await settle(0);
  return prevented;
};
const select = (api: GridApi<Row>, ids: string[]) =>
  act(async () => void api.setSelection(Sel.fromIds(ids)));

describe("<DataGrid>", () => {
  it("puts the parts together: header menus, filter popovers, row buttons, no dialog yet", async () => {
    await mount();
    expect($$("[data-bmesh-column-menu-trigger]").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Filter: Name" })).toBeTruthy();
    expect(rowButton("r0", "review")).toBeTruthy();
    expect(dialog()).toBeNull();
    // Nothing is selected and nothing is filtered: no chips, no bulk bar, no banner.
    expect($(".bmesh-filter-chip-bar")).toBeNull();
    expect($(".bmesh-bulk-toolbar")).toBeNull();
    expect($(".bmesh-select-all-banner")).toBeNull();
    expect($(".bmesh-toolbar")?.textContent).toBe("");
  });

  it("shows the chips of the filters, and the bulk bar and banner of a selection", async () => {
    const { api } = await mount();
    await act(async () => void api.setColumnFilter("region", { op: "eq", value: "emea" }));
    await settle();
    expect($(".bmesh-filter-chip-bar")).not.toBeNull();
    await select(api, ["r1", "r3"]);
    expect(screen.getByRole("region", { name: "Bulk actions" })).toBeTruthy();
    expect($(".bmesh-select-all-banner")).not.toBeNull();
  });

  it.each(["yes", "no"] as const)(
    "asks before a row button action, answered %s",
    async (answer) => {
      await mount();
      await press(rowButton("r1", "remove"));
      expect(dialog()?.textContent).toContain("Remove");
      expect(ran).not.toHaveBeenCalled();
      await press(dialogButton(answer === "yes" ? "Confirm" : "Cancel"));
      await settle();
      expect(dialog()).toBeNull();
      expect(ran.mock.calls).toEqual(answer === "yes" ? [["remove", "r1"]] : []);
    },
  );

  it.each(["yes", "no"] as const)(
    "offers the actions of the actions column in the context menu, and asks there too (%s)",
    async (answer) => {
      await mount();
      expect(await openMenu(cell("r2", "name"))).toBe(true);
      expect(within(menu()!).getByRole("menuitem", { name: "Review" })).toBeTruthy();
      await press(within(menu()!).getByRole("menuitem", { name: "Remove" }));
      expect(menu()).toBeNull();
      await press(dialogButton(answer === "yes" ? "Confirm" : "Cancel"));
      await settle();
      expect(ran.mock.calls).toEqual(answer === "yes" ? [["remove", "r2"]] : []);
    },
  );

  it.each(["yes", "no"] as const)("asks before a bulk action, answered %s", async (answer) => {
    const { api } = await mount();
    await select(api, ["r1", "r2"]);
    await press(screen.getByRole("button", { name: "Drop" }));
    expect(dialog()?.textContent).toContain("2 rows selected");
    await press(dialogButton(answer === "yes" ? "Confirm" : "Cancel"));
    await settle();
    expect(ran.mock.calls).toEqual(answer === "yes" ? [["drop", ["r1", "r2"]]] : []);
  });

  it("says what a bulk action did in the live region of the grid", async () => {
    const { api } = await mount();
    await select(api, ["r1"]);
    await press(screen.getByRole("button", { name: "Send" }));
    await settle(80);
    expect($(".bmesh-status")?.textContent).toContain("Send");
  });

  it("takes rowActions over the actions of the column", async () => {
    const other: RowAction<Row>[] = [
      { id: "archive", label: "Archive", scope: "row", onClick: (row) => ran("archive", row.id) },
    ];
    await mount({ props: { rowActions: other } });
    await openMenu(cell("r0", "name"));
    expect(within(menu()!).queryByRole("menuitem", { name: "Review" })).toBeNull();
    await press(within(menu()!).getByRole("menuitem", { name: "Archive" }));
    expect(ran).toHaveBeenCalledWith("archive", "r0");
  });

  it("keeps the menu of the browser where there is nothing to offer", async () => {
    await mount({
      adapter: makeAdapter(undefined, columns.slice(0, 3)),
    });
    expect(await openMenu(cell("r0", "name"))).toBe(false);
    expect(menu()).toBeNull();
  });

  it("keeps the menu of the browser for a row whose actions are all hidden", async () => {
    await mount({
      props: {
        rowActions: [{ ...rowActions[0]!, visible: (row) => row.id !== "r0" }],
      },
    });
    expect(await openMenu(cell("r0", "name"))).toBe(false);
    expect(await openMenu(cell("r1", "name"))).toBe(true);
  });

  it("opens and closes a group from its context menu, without row actions", async () => {
    const { api } = await mount({
      adapter: makeAdapter(undefined, columns.slice(0, 3)),
      groupBy: true,
    });
    // Not by a right click: happy-dom cannot read the selector of a group row. The browser test does that.
    const rowId = api.getSnapshot().rows[0]!.rowId;
    let prevented = false;
    await act(async () => {
      prevented = internalOf(api)._notifyContextMenu({
        target: "group",
        rowId,
        anchor: { x: 1, y: 1, width: 1, height: 1 },
      });
    });
    expect(prevented).toBe(true);
    await press(within(menu()!).getByRole("menuitem", { name: "Show amer" }));
    await settle();
    expect(api.getState().expandedGroups?.length).toBe(1);
  });

  it("ticks a group in a grouped grid, and offers the bulk actions on it", async () => {
    await mount({ groupBy: true });
    await press($(".bmesh-group-row input[type=checkbox]")!);
    await settle();
    expect(screen.getByRole("region", { name: "Bulk actions" }).textContent).toContain("100");
  });
});

describe("<DataGrid> parts", () => {
  it("turns each part off", async () => {
    const { api } = await mount({
      props: {
        toolbar: false,
        headerMenu: false,
        filterPopover: false,
        selectAllBanner: false,
        contextMenu: false,
      },
    });
    await select(api, ["r1"]);
    expect($(".bmesh-toolbar")).toBeNull();
    expect($("[data-bmesh-column-menu-trigger]")).toBeNull();
    expect(screen.queryByRole("button", { name: "Filter: Name" })).toBeNull();
    expect($(".bmesh-select-all-banner")).toBeNull();
    expect(await openMenu(cell("r0", "name"))).toBe(false);
    expect(menu()).toBeNull();
  });

  it("does not run an action that must ask when there is no dialog", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await mount({ props: { confirmDialog: false } });
    await press(rowButton("r1", "remove"));
    await settle();
    expect(dialog()).toBeNull();
    expect(ran).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('"remove" did not run'));
    error.mockRestore();
  });

  it("asks the app's own requestConfirm, for all three kinds, and shows no dialog", async () => {
    const requestConfirm = vi.fn().mockResolvedValue(true);
    const { api } = await mount({ props: { requestConfirm } });
    await press(rowButton("r1", "remove"));
    await openMenu(cell("r2", "name"));
    await press(within(menu()!).getByRole("menuitem", { name: "Remove" }));
    await select(api, ["r3"]);
    await press(screen.getByRole("button", { name: "Drop" }));
    await settle();
    expect(dialog()).toBeNull();
    expect(ran.mock.calls).toEqual([
      ["remove", "r1"],
      ["remove", "r2"],
      ["drop", ["r3"]],
    ]);
    expect(requestConfirm.mock.calls.map(([request]) => request.rowId)).toEqual([
      "r1",
      "r2",
      undefined,
    ]);
  });

  it("takes a function of the app in the place of a part", async () => {
    const { api } = await mount({
      props: {
        toolbar: () => <div data-own="toolbar" />,
        selectAllBanner: (banner) => (
          <div data-own="banner">{banner.visible ? "visible" : "hidden"}</div>
        ),
        headerMenu: (context) => <i data-own="menu">{context.label}</i>,
        filterPopover: () => <i data-own="filter" />,
        contextMenu: (context) => <div data-own="context">{context.menu.target}</div>,
        confirmDialog: (state) => (
          <div data-own="confirm">
            {state.pending ? (
              <button type="button" onClick={() => state.resolve(true)}>
                Yes
              </button>
            ) : null}
          </div>
        ),
      },
    });
    expect($(".bmesh-toolbar [data-own=toolbar]")).not.toBeNull();
    expect($(".bmesh-filter-chip-bar, .bmesh-bulk-toolbar")).toBeNull();
    expect($("[data-own=banner]")?.textContent).toBe("hidden");
    expect($$("[data-own=menu]").map((element) => element.textContent)).toContain("Name");
    expect($("[data-own=filter]")).not.toBeNull();
    expect($("[data-bmesh-column-menu-trigger]")).toBeNull();
    await select(api, ["r1"]);
    expect($("[data-own=banner]")?.textContent).toBe("visible");
    expect(await openMenu(cell("r0", "name"))).toBe(true);
    expect($("[data-own=context]")?.textContent).toBe("cell");
    await press(rowButton("r1", "remove"));
    await press(screen.getByRole("button", { name: "Yes" }));
    await settle();
    expect(ran).toHaveBeenCalledWith("remove", "r1");
    expect(dialog()).toBeNull();
  });

  it("gives the toolbar context to a render function, inside the toolbar of the grid", async () => {
    const { api } = await mount({
      props: {
        toolbar: (context) => (
          <button type="button" onClick={() => context.runBulkAction(bulkActions[0]!)}>
            {context.selection.count} chosen
          </button>
        ),
      },
    });
    await select(api, ["r1", "r2"]);
    const toolbar = screen.getByRole("toolbar");
    await press(within(toolbar).getByRole("button", { name: "2 chosen" }));
    await settle();
    expect(ran).toHaveBeenCalledWith("send");
  });

  it("gives announcements to a live region of the app, or none", async () => {
    const own = await mount({
      props: { liveRegion: (message) => <p data-own="live">{message}</p> },
    });
    await select(own.api, ["r1"]);
    await press(screen.getByRole("button", { name: "Send" }));
    await settle(80);
    expect($("[data-own=live]")?.textContent).toContain("Send");
    expect($(".bmesh-status")?.textContent).not.toContain("Send");
    cleanup();

    const none = await mount({ props: { liveRegion: false } });
    await select(none.api, ["r1"]);
    await press(screen.getByRole("button", { name: "Send" }));
    await settle(80);
    expect($(".bmesh-status")?.textContent ?? "").not.toContain("Send");
  });

  it("passes every other prop to <BMesh>, also one that it does not know yet", async () => {
    await mount({ props: { footer: "count", newerProp: "x" } as never });
    expect(grid.props.newerProp).toBe("x");
    expect(grid.props.footer).toBe("count");
    expect($(".bmesh-footer")?.textContent).toContain("200");
  });

  it("offers nothing that the adapter cannot do", async () => {
    const { api } = await mount({
      adapter: makeAdapter({
        filtering: { enabled: false, operators: [] },
        grouping: { enabled: false },
        selectAllAcrossPages: false,
      }),
    });
    expect(screen.queryByRole("button", { name: "Filter: Name" })).toBeNull();
    await press(screen.getByRole("button", { name: "Column menu: Name" }));
    expect(screen.getByRole("menuitem", { name: "Sort ascending" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: /Group by/ })).toBeNull();
    await select(api, ["r1"]);
    expect($(".bmesh-select-all-banner")).toBeNull();
  });

  it("works on a grid without selection", async () => {
    const api = createGrid<Row>({ adapter: makeAdapter(), getRowId });
    grids.push(api);
    render(
      <DataGrid api={api} aria-label="Plain" bulkActions={bulkActions} rowActions={rowActions} />,
    );
    await act(async () => api.start());
    await settle();
    expect($(".bmesh-bulk-toolbar")).toBeNull();
    expect($(".bmesh-select-all-banner")).toBeNull();
    // Nothing can ever be in the line of a selection, so there is none, with bulk actions or without.
    expect($(".bmesh-selection-room")).toBeNull();
    expect(await openMenu(cell("r1", "name"))).toBe(true);
    await press(within(menu()!).getByRole("menuitem", { name: "Remove" }));
    await press(dialogButton("Confirm"));
    await settle();
    expect(ran).toHaveBeenCalledWith("remove", "r1");
  });

  it("says nothing of its own: every word is one of the message catalogue", async () => {
    // Each message is its key, so a word that did not come from the catalogue has no "§".
    const messages = Object.fromEntries(Object.keys(shellMessages).map((key) => [key, `§${key}`]));
    const { api } = await mount({ props: {}, messages });
    await act(async () => void api.setColumnFilter("region", { op: "eq", value: "emea" }));
    await settle();
    await select(api, ["r1"]);
    await press(screen.getByRole("button", { name: "Drop" }));
    const own = (element: HTMLElement) =>
      element.getAttribute("aria-label") ?? element.textContent ?? "";
    // The labels of the actions are the app's.
    const appWords = new Set(["Send", "Drop", "Review", "Remove"]);
    const controls = $$(
      ".bmesh-toolbar button, .bmesh-toolbar [role=region], .bmesh-select-all-banner button, " +
        "[data-bmesh-confirm-dialog] button, [data-bmesh-confirm-dialog] h2, " +
        "[role=columnheader] button",
    ).filter((element) => !appWords.has(element.textContent ?? ""));
    expect(controls.length).toBeGreaterThan(8);
    expect(controls.map(own).filter((text) => !text.includes("§"))).toEqual([]);
  });

  it("asks and runs once under StrictMode", async () => {
    render(
      <StrictMode>
        <Page adapter={makeAdapter()} onApi={() => {}} />
      </StrictMode>,
    );
    await settle();
    await openMenu(cell("r2", "name"));
    await press(within(menu()!).getByRole("menuitem", { name: "Remove" }));
    await press(dialogButton("Confirm"));
    await settle();
    expect(ran.mock.calls).toEqual([["remove", "r2"]]);
  });

  it("keeps two grids of one page apart", async () => {
    const apis: GridApi<Row>[] = [];
    render(
      <>
        <Page adapter={makeAdapter()} label="First" onApi={(api) => (apis[0] = api)} />
        <Page adapter={makeAdapter()} label="Second" onApi={(api) => (apis[1] = api)} />
      </>,
    );
    await settle();
    const [first, second] = $$("[data-bmesh-root]");
    await openMenu(second!.querySelector<HTMLElement>('[data-bmesh-row-id="r4"] [role=gridcell]')!);
    expect($$("[data-bmesh-context-menu]")).toHaveLength(1);
    await press(within(menu()!).getByRole("menuitem", { name: "Remove" }));
    expect($$("[data-bmesh-confirm-dialog]")).toHaveLength(1);
    await press(dialogButton("Confirm"));
    await settle();
    expect(ran.mock.calls).toEqual([["remove", "r4"]]);
    await select(apis[0]!, ["r1"]);
    expect(first!.parentElement!.querySelector(".bmesh-bulk-toolbar")).not.toBeNull();
    expect(second!.parentElement!.querySelector(".bmesh-bulk-toolbar")).toBeNull();
  });
});

describe("<DataGrid> renders", () => {
  it("does not render for a focus move or a scroll, and neither do its parts", async () => {
    const renders = { toolbar: 0, banner: 0, confirm: 0, live: 0 };
    const { api } = await mount({
      props: {
        toolbar: () => void (renders.toolbar += 1),
        selectAllBanner: () => void (renders.banner += 1),
        confirmDialog: () => void (renders.confirm += 1),
        liveRegion: () => void (renders.live += 1),
      },
    });
    await select(api, ["r1"]);
    await settle(400);
    expect(Object.values(renders).every((count) => count > 0)).toBe(true);
    const before = { ...renders, grid: grid.renders };
    await act(async () => expect(api.focusCell("r2", "name").ok).toBe(true));
    await act(async () => expect(api.focusCell("r3", "region").ok).toBe(true));
    await settle();
    expect({ ...renders, grid: grid.renders }).toEqual(before);
    const scroller = $(".bmesh-viewport")!;
    for (const top of [400, 1200, 2400]) {
      await act(async () => {
        scroller.scrollTop = top;
        scroller.dispatchEvent(new Event("scroll"));
      });
      await settle();
    }
    expect(api.getSnapshot().viewport.scrollTop).toBe(2400);
    expect({ ...renders, grid: grid.renders }).toEqual(before);
  });

  it("does not render the grid when it asks, or opens its menu", async () => {
    await mount();
    const before = grid.renders;
    await press(rowButton("r1", "remove"));
    await press(dialogButton("Cancel"));
    await openMenu(cell("r2", "name"));
    await press(within(menu()!).getByRole("menuitem", { name: "Review" }));
    await settle();
    expect(grid.renders).toBe(before);
  });
});

describe("<DataGrid> an act that is refused, and the room of a selection", () => {
  const without = (id: string) => rows.filter((row) => row.id !== id);

  it.each([
    ["target-removed", without("r2")],
    ["not-allowed", rows.map((row) => (row.id === "r2" ? { ...row, amount: -1 } : row))],
  ] as const)("says %s as a warning of the grid", async (reason, next) => {
    const adapter = makeAdapter() as InMemoryAdapter<Row>;
    const actions: RowAction<Row>[] = [{ ...rowActions[0]!, disabled: (row) => row.amount < 0 }];
    const { api } = await mount({ adapter, props: { rowActions: actions } });
    const warnings: unknown[] = [];
    api.events.warning.subscribe((event) => warnings.push(event));
    await openMenu(cell("r2", "name"));
    await act(async () => adapter.setData(next));
    await settle(80);
    await press(within(menu()!).getByRole("menuitem", { name: "Review" }));
    await settle();
    expect(ran).not.toHaveBeenCalled();
    expect(warnings).toMatchObject([
      { kind: "action-confirm-dismissed", actionId: "review", reason },
    ]);
  });

  it("shows the reason of a row that was locked behind an open menu", async () => {
    let isLocked = false;
    const split = unlessRowLocked<Row>(
      { id: "split", label: "Split", scope: "row", onClick: (row) => ran("split", row.id) },
      "This item is closed",
    );
    await mount({
      options: { interaction: { isRowLocked: () => isLocked } },
      props: { rowActions: [split] },
    });
    await openMenu(cell("r2", "name"));
    isLocked = true;
    await press(within(menu()!).getByRole("menuitem", { name: "Split" }));
    await settle(80);
    expect(ran).not.toHaveBeenCalled();
    expect($(".bmesh-refusal")?.textContent).toBe("This item is closed");
  });

  it("has no line for a selection without bulk actions and without checkboxes", async () => {
    const api = createGrid<Row>({
      adapter: makeAdapter(),
      getRowId,
      selection: scopedSelection(),
    });
    grids.push(api);
    render(<DataGrid api={api} aria-label="Read only" />);
    await act(async () => api.start());
    await settle();
    await select(api, ["r1"]);
    expect($(".bmesh-selection-room")).toBeNull();
    expect($(".bmesh-bulk-toolbar")).toBeNull();
    expect($(".bmesh-select-all-banner")).toBeNull();
  });
});
