// @vitest-environment happy-dom
import {
  createGrid,
  InMemoryAdapter,
  Sel,
  type Adapter,
  type AdapterCapabilities,
  type BulkAction,
  type ColumnDef,
  type GridApi,
  type RowAction,
} from "@bmesh/core";
import { shellMessages } from "@bmesh/core/internal";
import {
  BMesh,
  BMeshToolbar,
  selectionColumn,
  useConfirmDialogState,
  useGridApi,
  useSelectionBanner,
  type UseGridApiOptions,
} from "@bmesh/react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stubViewportSize, type ViewportStub } from "../../react/src/hooks/test-viewport";
import { DataGrid, type DataGridProps } from "./data-grid";
import { internalOf } from "./internal-api";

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
  columns?: UseGridApiOptions<Row>["columns"];
  options?: Partial<UseGridApiOptions<Row>>;
  props?: Extra;
  adapter?: Adapter<Row>;
  groupBy?: boolean;
  label?: string;
  messages?: Record<string, string>;
}

const Page = ({
  adapter,
  groupBy,
  label,
  props,
  messages,
  columns: own,
  options,
  onApi,
}: MountOptions & { adapter: Adapter<Row>; onApi: (api: GridApi<Row>) => void }) => {
  const api = useGridApi<Row>({
    adapter,
    getRowId,
    columns: [selectionColumn(), ...(own ?? [])],
    ...options,
    ...(messages ? { messages } : {}),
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

const without = (id: string) => rows.filter((row) => row.id !== id);
const item = (name: string) => within(menu()!).getByRole("menuitem", { name });

describe("review: which act, on which row", () => {
  it("the menu runs the action that the row button runs, when the page gives the column its actions", async () => {
    // The adapter keeps the actions it was made with; the page gives the ones that read what it has now.
    const now: RowAction<Row>[] = [
      { id: "review", label: "Review", scope: "row", onClick: (row) => ran("page", row.id) },
    ];
    await mount({ columns: [{ id: "actions", actions: now }] as never });
    await press(rowButton("r1", "review"));
    await openMenu(cell("r1", "name"));
    await press(item("Review"));
    expect(ran.mock.calls).toEqual([
      ["page", "r1"],
      ["page", "r1"],
    ]);
  });

  it("does not run on a row that left while its menu was open", async () => {
    const adapter = makeAdapter() as InMemoryAdapter<Row>;
    await mount({ adapter });
    await openMenu(cell("r2", "name"));
    await act(async () => adapter.setData(without("r2")));
    await settle(80);
    expect(cell("r2", "name")).toBeNull();
    if (menu()) await press(item("Remove"));
    if (dialog()) await press(dialogButton("Confirm"));
    await settle();
    expect(ran.mock.calls).toEqual([]);
  });

  it.each(["button", "menu"])("closes the dialog of a row that leaves (%s)", async (from) => {
    const adapter = makeAdapter() as InMemoryAdapter<Row>;
    await mount({ adapter });
    if (from === "button") await press(rowButton("r2", "remove"));
    else {
      await openMenu(cell("r2", "name"));
      await press(item("Remove"));
    }
    expect(dialog()).not.toBeNull();
    await act(async () => adapter.setData(without("r2")));
    await settle(80);
    expect(dialog()).toBeNull();
    expect(ran.mock.calls).toEqual([]);
  });

  it("a row action that is not allowed any more after the yes does not run", async () => {
    const adapter = makeAdapter() as InMemoryAdapter<Row>;
    const actions: RowAction<Row>[] = [{ ...rowActions[1]!, disabled: (row) => row.amount < 0 }];
    await mount({ adapter, columns: [{ id: "actions", actions }] as never });
    await press(rowButton("r2", "remove"));
    await act(async () =>
      adapter.setData(rows.map((row) => (row.id === "r2" ? { ...row, amount: -1 } : row))),
    );
    await settle(80);
    await press(dialogButton("Confirm"));
    await settle();
    expect(ran.mock.calls).toEqual([]);
  });

  it("a bulk action runs on what the dialog says when the selection changes behind it", async () => {
    const { api } = await mount();
    await select(api, ["r1", "r2"]);
    await press(screen.getByRole("button", { name: "Drop" }));
    await select(api, ["r3"]);
    expect(dialog()?.textContent).toContain("1 row selected");
    await press(dialogButton("Confirm"));
    await settle();
    expect(ran.mock.calls).toEqual([["drop", ["r3"]]]);
  });

  it("a bulk action does not run when the selection goes behind the dialog", async () => {
    const { api } = await mount();
    await select(api, ["r1", "r2"]);
    await press(screen.getByRole("button", { name: "Drop" }));
    await select(api, []);
    await settle();
    expect(dialog()).toBeNull();
    expect(ran.mock.calls).toEqual([]);
  });

  it("asks once and runs once for one row, when the app asks and the menu is used twice", async () => {
    const answers: ((yes: boolean) => void)[] = [];
    const requestConfirm = vi.fn(() => new Promise<boolean>((done) => answers.push(done)));
    await mount({ props: { requestConfirm } });
    for (let i = 0; i < 2; i += 1) {
      await openMenu(cell("r2", "name"));
      await press(item("Remove"));
    }
    await act(async () => answers.forEach((yes) => yes(true)));
    await settle();
    expect(ran.mock.calls).toEqual([["remove", "r2"]]);
  });

  it("does not start an action of the menu again while it runs", async () => {
    let finish = (): void => {};
    const slow: RowAction<Row>[] = [
      {
        id: "pay",
        label: "Pay",
        scope: "row",
        onClick: (row) => {
          ran("pay", row.id);
          return new Promise<void>((done) => (finish = done));
        },
      },
    ];
    await mount({ props: { rowActions: slow } });
    await openMenu(cell("r2", "name"));
    await press(item("Pay"));
    if (menu()) await act(async () => fireEvent.keyDown(menu()!, { key: "Escape" }));
    await openMenu(cell("r2", "name"));
    await press(item("Pay"));
    finish();
    await settle();
    expect(ran.mock.calls).toEqual([["pay", "r2"]]);
  });

  it("a second act while the dialog is open cancels the first", async () => {
    const { api } = await mount();
    await select(api, ["r5"]);
    await press(rowButton("r1", "remove"));
    await press(rowButton("r2", "remove"));
    await press(dialogButton("Confirm"));
    await settle();
    expect(ran.mock.calls).toEqual([["remove", "r2"]]);
    expect(dialog()).toBeNull();
    await press(rowButton("r1", "remove"));
    await press($(".bmesh-bulk-toolbar [data-bmesh-action-id=drop]")!);
    await press(dialogButton("Confirm"));
    await settle();
    expect(ran.mock.calls.slice(1)).toEqual([["drop", ["r5"]]]);
  });

  it.each([
    ["taken away", { confirmDialog: false }],
    ["replaced", { confirmDialog: () => <i /> }],
    ["asked by the app", { requestConfirm: () => Promise.resolve(true) }],
  ] as [string, Extra][])("an open dialog that is %s is a no", async (_, next) => {
    const adapter = makeAdapter();
    const { view } = await mount({ adapter });
    await press(rowButton("r1", "remove"));
    view.rerender(<Page adapter={adapter} onApi={() => {}} props={next} />);
    await settle();
    expect(dialog()).toBeNull();
    expect(ran.mock.calls).toEqual([]);
  });
});

describe("review: another grid in the same <DataGrid>", () => {
  const twoGrids = async () => {
    const make = () => createGrid<Row>({ adapter: makeAdapter(), getRowId });
    const [first, second] = [make(), make()];
    grids.push(first, second);
    const seen: string[] = [];
    const actions: RowAction<Row>[] = ["Review", "Remove"].map((label) => ({
      id: label.toLowerCase(),
      label,
      scope: "row",
      requiresConfirm: label === "Remove",
      onClick: (_, ctx) => void seen.push(ctx.gridApi === first ? "first" : "second"),
    }));
    const page = (api: GridApi<Row>) => (
      <DataGrid api={api} aria-label="Items" rowActions={actions} bulkActions={bulkActions} />
    );
    const view = render(page(first));
    await act(async () => (first.start(), second.start()));
    await settle();
    return { seen, swap: async () => (view.rerender(page(second)), settle()) };
  };

  it("a menu of the first grid does not act on the second", async () => {
    const { seen, swap } = await twoGrids();
    await openMenu(cell("r2", "name"));
    await swap();
    if (menu()) await press(item("Review"));
    expect(seen).not.toContain("second");
  });

  it("a dialog of the first grid does not stay over the second", async () => {
    const { seen, swap } = await twoGrids();
    await openMenu(cell("r2", "name"));
    await press(item("Remove"));
    await swap();
    if (dialog()) await press(dialogButton("Confirm"));
    await settle();
    expect(seen).toEqual([]);
  });
});

describe("review: controls and places", () => {
  it("INV-23 offers no sort item when the adapter cannot sort", async () => {
    await mount({ adapter: makeAdapter({ sorting: { enabled: false } as never }) });
    await press(screen.getByRole("button", { name: "Column menu: Name" }));
    expect(screen.queryAllByRole("menuitem", { name: /sort/i }).map((e) => e.textContent)).toEqual(
      [],
    );
  });

  it.each(["dialog", "filter", "context", "column"])(
    "R-APP-34 %s is in portalContainer",
    async (part) => {
      const container = document.createElement("div");
      document.body.append(container);
      await mount({ options: { portalContainer: container } });
      if (part === "dialog") await press(rowButton("r1", "remove"));
      if (part === "filter") await press(screen.getByRole("button", { name: "Filter: Name" }));
      if (part === "context") await openMenu(cell("r1", "name"));
      if (part === "column") await press(screen.getByRole("button", { name: "Column menu: Name" }));
      await settle();
      const popup = $(
        "[data-bmesh-confirm-dialog],[data-bmesh-column-filter-popover],[role=menu]",
      )!;
      expect(popup).not.toBeNull();
      expect(container.contains(popup)).toBe(true);
      container.remove();
    },
  );

  it("offers nothing on a grid whose features are off, and says nothing in the console", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const api = createGrid<Row>({
      adapter: makeAdapter(
        {
          filtering: { enabled: false, operators: [] },
          grouping: { enabled: false },
          sorting: { enabled: false } as never,
          selectAllAcrossPages: false,
        },
        columns.slice(0, 3),
      ),
      getRowId,
    });
    grids.push(api);
    render(<DataGrid api={api} aria-label="Off" bulkActions={bulkActions} />);
    await act(async () => api.start());
    await settle();
    expect($(".bmesh-bulk-toolbar")).toBeNull();
    expect($(".bmesh-select-all-banner")).toBeNull();
    expect(await openMenu(cell("r1", "name"))).toBe(false);
    expect(error.mock.calls).toEqual([]);
    error.mockRestore();
  });

  it("announces the same bulk action twice in a region of the app", async () => {
    const seen: string[] = [];
    const { api } = await mount({
      props: { liveRegion: (message) => (seen.push(message), (<p data-own="live">{message}</p>)) },
    });
    await select(api, ["r1"]);
    const changes: number[] = [];
    new MutationObserver((list) => changes.push(list.length)).observe($("[data-own=live]")!, {
      childList: true,
      characterData: true,
      subtree: true,
    });
    await press(screen.getByRole("button", { name: "Send" }));
    await settle(80);
    const once = changes.length;
    await press(screen.getByRole("button", { name: "Send" }));
    await settle(80);
    expect(once).toBeGreaterThan(0);
    expect(changes.length).toBeGreaterThan(once);
  });
});

describe("review: words and closed groups", () => {
  it("every word of an open popup is of the catalogue", async () => {
    const messages = Object.fromEntries(Object.keys(shellMessages).map((key) => [key, `§${key}`]));
    await mount({ messages });
    const words = (selector: string) =>
      [...document.querySelectorAll(selector)]
        .map((element) => element.getAttribute("aria-label") ?? element.textContent ?? "")
        .filter((text) => text !== "" && !text.includes("§"));
    await press($("[data-bmesh-column-menu-trigger]")!);
    expect(document.querySelectorAll("[role=menuitem]").length).toBeGreaterThan(8);
    expect(words("[role=menuitem], [data-bmesh-column-width]")).toEqual([]);
    await act(async () => fireEvent.keyDown($("[role=menu]")!, { key: "Escape" }));
    await press($('[role=columnheader] button[aria-haspopup="dialog"]')!);
    const popover = "[data-bmesh-column-filter-popover]";
    expect($(popover)).not.toBeNull();
    expect(words(`${popover} option, ${popover} select, ${popover} button`)).toEqual([]);
  });

  it("item 4: a group that stays closed says why in the menu, and does not open", async () => {
    const { api } = await mount({ groupBy: true });
    const group = api.getSnapshot().rows[0]!;
    const real = api.getRenderRow.bind(api);
    vi.spyOn(api, "getRenderRow").mockImplementation((id) => {
      const row = real(id);
      return row?.kind === "group" ? { ...row, whyClosed: "No equality" } : row;
    });
    const toggle = vi.spyOn(api, "toggleGroup");
    await act(async () => {
      internalOf(api)._notifyContextMenu({
        target: "group",
        rowId: group.rowId,
        anchor: { x: 1, y: 1, width: 1, height: 1 },
      });
    });
    const entry = within(menu()!).getByRole("menuitem");
    expect(entry.title).toContain("No equality");
    await press(entry);
    expect(toggle).not.toHaveBeenCalled();
  });
});

describe("review: the parts wired by hand beside <DataGrid>", () => {
  const count = async (dataGrid: boolean) => {
    const renders = { toolbar: 0, banner: 0, header: 0, filter: 0, dialog: 0 };
    const slots = {
      headerMenu: () => ((renders.header += 1), null),
      filterPopover: () => ((renders.filter += 1), null),
    };
    const toolbar = () => ((renders.toolbar += 1), null);
    const adapter = makeAdapter() as InMemoryAdapter<Row>;
    let api!: GridApi<Row>;
    const Hand = () => {
      api = useGridApi<Row>({ adapter, getRowId, columns: [selectionColumn()] });
      const confirm = useConfirmDialogState(api);
      useSelectionBanner(api);
      renders.banner += 1;
      renders.dialog += 1;
      return (
        <>
          <BMeshToolbar api={api} bulkActions={bulkActions} renderStart={toolbar} />
          <BMesh
            api={api}
            aria-label="Hand"
            requestConfirm={confirm.request}
            renderColumnHeaderControls={slots.headerMenu}
            renderColumnFilterControl={slots.filterPopover}
          />
        </>
      );
    };
    if (dataGrid) {
      ({ api } = await mount({
        adapter,
        props: {
          ...slots,
          toolbar,
          selectAllBanner: () => ((renders.banner += 1), null),
          confirmDialog: () => ((renders.dialog += 1), null),
        },
      }));
    } else {
      render(<Hand />);
      await settle();
    }
    const steps: Record<string, () => unknown> = {
      focus: () => api.focusCell("r2", "name"),
      scroll: () => {
        const scroller = $(".bmesh-viewport")!;
        scroller.scrollTop = 1200;
        scroller.dispatchEvent(new Event("scroll"));
      },
      select: () => api.setSelection(Sel.fromIds(["r1"])),
      patch: () =>
        adapter.setData(rows.map((row) => (row.id === "r1" ? { ...row, amount: 999 } : row))),
    };
    const result: Record<string, typeof renders> = {};
    for (const [name, step] of Object.entries(steps)) {
      await settle(100);
      const before = { ...renders };
      await act(async () => void step());
      await settle(100);
      result[name] = Object.fromEntries(
        Object.entries(renders).map(([key, value]) => [key, value - before[key as "toolbar"]]),
      ) as typeof renders;
    }
    cleanup();
    return result;
  };

  it("renders no part more often", async () => {
    const hand = await count(false);
    const own = await count(true);
    for (const step of Object.keys(hand)) {
      for (const [part, renders] of Object.entries(own[step]!)) {
        expect(renders, `${part} after ${step}`).toBeLessThanOrEqual(
          hand[step]![part as "toolbar"],
        );
      }
    }
  });
});
