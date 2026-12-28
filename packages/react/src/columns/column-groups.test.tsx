// @vitest-environment happy-dom

// Column groups (ADR-0029): which headers there are, what they say to a screen reader, how the option
// follows its prop, and the keys between the two header rows.
import {
  createGrid,
  InMemoryAdapter,
  encodeViewToken,
  viewState,
  type ColumnDef,
  type GridApi,
} from "@bmesh/core";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { Profiler, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BMesh } from "../components/bmesh";
import { TotalsFooter } from "../components/totals-footer";
import { useColumnLayout } from "../hooks/use-column-layout";
import { useGridApi, type UseGridApiOptions } from "../hooks/use-grid-api";
import { settleReal } from "../hooks/test-adapters";
import { columnGroups, type ReactColumnGroup } from "./column-groups";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

type Row = Record<string, string>;
const IDS = ["item", "date", "ref", "amount", "account", "booked", "note"];
const columns = IDS.map((id): ColumnDef<Row> => ({ id, field: id, type: "string", width: 100 }));
const rows: Row[] = ["1", "2", "3"].map((n) =>
  Object.fromEntries(IDS.map((id) => [id, `${id} ${n}`])),
);
const getRowId = (row: Row): string => row.item!;
const BANK: ReactColumnGroup = {
  id: "bank",
  header: "Bank",
  columns: ["date", "ref", "amount"],
};
const LEDGER: ReactColumnGroup = { id: "ledger", header: "Ledger", columns: ["account", "booked"] };

const makeAdapter = () => {
  const adapter = new InMemoryAdapter<Row>({ rows, columns, getRowId });
  const reads = vi.spyOn(adapter, "getRows");
  return { adapter, reads };
};

let api: GridApi<Row>;
let commits = 0;
const Page = ({ footer, ...options }: UseGridApiOptions<Row> & { footer?: ReactNode }) => {
  api = useGridApi<Row>(options);
  return (
    <Profiler id="grid" onRender={() => (commits += 1)}>
      <BMesh api={api} aria-label="Items" footer={footer as never} />
    </Profiler>
  );
};

const mount = async (options: Partial<UseGridApiOptions<Row>> & { footer?: ReactNode } = {}) => {
  const { adapter, reads } = makeAdapter();
  const all = {
    adapter,
    getRowId,
    deferUntilSized: false,
    columnGroups: columnGroups([BANK, LEDGER]),
    ...options,
  };
  const view = render(<Page {...all} />);
  await act(async () => settleReal());
  const again = async (next: Partial<UseGridApiOptions<Row>>): Promise<void> => {
    view.rerender(<Page {...all} {...next} />);
    await act(async () => settleReal());
  };
  return { reads, again };
};

const cells = (): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>(".bmesh-header-group"),
];
/** Each header of a group: what it says, from which column (`aria-colindex`), and over how many. */
const headers = (): string[] =>
  cells().map(
    (cell) =>
      `${cell.textContent} ${cell.getAttribute("aria-colindex")}+${cell.getAttribute("aria-colspan")}`,
  );
const header = (id: string): HTMLElement =>
  document.querySelector<HTMLElement>(`[role="columnheader"][data-bmesh-column-id="${id}"]`)!;
const said: string[] = [];

beforeEach(() => {
  said.length = 0;
  vi.spyOn(console, "warn").mockImplementation((text) => void said.push(String(text)));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("which headers there are", () => {
  it("one over each unbroken run, and none over a column without a group", async () => {
    await mount();
    expect(headers()).toEqual(["Bank 2+3", "Ledger 5+2"]);
    expect(cells().map((cell) => [cell.style.width, cell.style.insetInlineStart])).toEqual([
      ["300px", "100px"],
      ["200px", "400px"],
    ]);
  });

  it("a column that moves out of its group splits it, and one that comes back joins it", async () => {
    await mount();
    act(() => void api.setColumnOrder(["item", "date", "account", "ref", "amount", "booked"]));
    expect(headers()).toEqual(["Bank 2+1", "Ledger 3+1", "Bank 4+2", "Ledger 6+1"]);
    act(() => void api.setColumnOrder(IDS));
    expect(headers()).toEqual(["Bank 2+3", "Ledger 5+2"]);
  });

  it("a hidden column narrows its group, and joins its neighbours", async () => {
    await mount();
    act(() => void api.setColumnVisibility("ref", false));
    expect(headers()).toEqual(["Bank 2+2", "Ledger 4+2"]);
    act(() => void api.setColumnOrder(["item", "date", "note", "ref", "amount"]));
    act(() => void api.setColumnVisibility("note", false));
    expect(headers()[0]).toBe("Bank 2+2");
  });

  it("a pinned zone ends a run, on both sides", async () => {
    await mount();
    act(() => void api.setColumnPinning("date", "start"));
    act(() => void api.setColumnPinning("booked", "end"));
    expect(headers()).toEqual(["Bank 1+1", "Bank 3+2", "Ledger 5+1", "Ledger 7+1"]);
    const zones = cells().map((cell) => cell.closest("[data-pinned-pane]")?.className ?? "main");
    expect(zones).toEqual([
      "bmesh-pane bmesh-pane-start",
      "main",
      "main",
      "bmesh-pane bmesh-pane-end",
    ]);
  });

  it("a pinned column without a group keeps its place, and actions have none on paper", async () => {
    const actions = { id: "acts", type: "actions" as const, actions: [], width: 80 };
    await mount({ columns: [actions] });
    act(() => void api.setColumnPinning("booked", "end"));
    act(() => void api.setColumnPinning("note", "end"));
    act(() => void api.setColumnPinning("acts", "end"));
    const places = [...document.querySelectorAll<HTMLElement>(".bmesh-header-groups-strip > *")];
    expect(
      places.map(({ dataset, style }) => [
        dataset.bmeshColumnGroup ?? dataset.bmeshColumnType ?? "",
        style.width,
      ]),
    ).toEqual([
      ["ledger", "100px"],
      ["", "100px"],
      ["actions", "80px"], // `print.css` hides this type
    ]);
  });

  it("a resize widens the group", async () => {
    await mount();
    act(() => void api.setColumnWidth("ref", 170));
    expect(cells().map((cell) => cell.style.width)).toEqual(["370px", "200px"]);
    expect(cells()[1]!.style.insetInlineStart).toBe("470px");
  });

  it("without a visible column a group has no header, and without any there is no row", async () => {
    await mount();
    for (const id of BANK.columns) act(() => void api.setColumnVisibility(id, false));
    expect(headers()).toEqual(["Ledger 2+2"]);
    for (const id of LEDGER.columns) act(() => void api.setColumnVisibility(id, false));
    expect(document.querySelector(".bmesh-header-groups")).toBeNull();
    expect(header("item").closest('[role="row"]')!.getAttribute("aria-rowindex")).toBe("1");
    act(() => void api.setColumnVisibility("ref", true));
    expect(headers()).toEqual(["Bank 2+1"]);
    expect(header("item").closest('[role="row"]')!.getAttribute("aria-rowindex")).toBe("2");
  });

  it("a grid that `createGrid` made has them too", async () => {
    const { adapter } = makeAdapter();
    const own = createGrid<Row>({ adapter, getRowId, columnGroups: columnGroups([BANK]) });
    render(<BMesh api={own} aria-label="Items" />);
    await act(async () => settleReal());
    expect(headers()).toEqual(["Bank 2+3"]);
    act(() => own.destroy());
  });

  it("without the option the header is the one row that it was", async () => {
    await mount({ columnGroups: undefined });
    const row = document.querySelector(".bmesh-header")!;
    expect(row.getAttribute("role")).toBe("row");
    expect(row.getAttribute("aria-rowindex")).toBe("1");
    expect(row.parentElement!.classList.contains("bmesh")).toBe(true);
    expect(document.querySelector(".bmesh-header-row")).toBeNull();
  });
});

describe("the label", () => {
  it("is the id without a header, and can be drawn by the app: the name stays", async () => {
    const seen: string[][] = [];
    await mount({
      columnGroups: columnGroups([
        { id: "bank", columns: BANK.columns },
        {
          ...LEDGER,
          renderLabel: ({ label, columnIds, group }) => {
            seen.push([group.id, ...columnIds]);
            return <b>{label} (2)</b>;
          },
        },
      ]),
    });
    expect(headers()).toEqual(["bank 2+3", "Ledger (2) 5+2"]);
    expect(cells().map((cell) => cell.getAttribute("aria-label"))).toEqual([null, "Ledger"]);
    expect(seen[0]).toEqual(["ledger", "account", "booked"]);
  });

  it("`null` and `false` leave the name", async () => {
    const own = [null, false].map((nothing, i): ReactColumnGroup => ({
      ...[BANK, LEDGER][i]!,
      renderLabel: () => nothing,
    }));
    await mount({ columnGroups: columnGroups(own) });
    expect(headers()).toEqual(["Bank 2+3", "Ledger 5+2"]);
    expect(cells()[0]!.hasAttribute("aria-label")).toBe(false);
  });
});

describe("rows of a screen reader", () => {
  const indexes = (selector: string): (string | null)[] =>
    [...document.querySelectorAll(selector)].map((row) => row.getAttribute("aria-rowindex"));

  it("each index and the count grow by one, with the option only", async () => {
    const pinned = { pinnedTop: [rows[0]!], pinnedBottom: [rows[1]!], footer: "count" };
    const all =
      ".bmesh > [role='row'], .bmesh > .bmesh-header [role='row'], [role='rowgroup'] [role='row']";
    const read = () => ({
      count: document.querySelector(".bmesh")!.getAttribute("aria-rowcount"),
      header: indexes(".bmesh-header[role='row'], .bmesh-header [role='row']"),
      top: indexes(".bmesh-pinned-top [role='row']"),
      body: indexes(".bmesh-viewport [role='row']"),
      bottom: indexes(".bmesh-pinned-bottom [role='row']"),
      footer: indexes(".bmesh-footer"),
      all: new Set(indexes(all)).size,
    });
    const { again } = await mount({ ...pinned, columnGroups: undefined });
    expect(read()).toMatchObject({
      count: "7",
      header: ["1"],
      top: ["2"],
      body: ["3", "4", "5"],
      bottom: ["6"],
      footer: ["7"],
      all: 7,
    });
    await again({ columnGroups: columnGroups([BANK]) });
    expect(read()).toMatchObject({
      count: "8",
      header: ["1", "2"],
      top: ["3"],
      body: ["4", "5", "6"],
      bottom: ["7"],
      footer: ["8"],
      all: 8,
    });
  });

  it("the totals row follows", async () => {
    await mount({ footer: <TotalsFooter /> });
    expect(indexes(".bmesh-footer")).toEqual(["6"]);
  });

  it("the grid owns rows and rowgroups only, and a column header says its own name", async () => {
    await mount();
    const roles = [...document.querySelector(".bmesh")!.children].map((el) =>
      el.getAttribute("role"),
    );
    expect(new Set(roles)).toEqual(new Set(["rowgroup"]));
    expect(header("ref").textContent).toBe("ref");
    expect(cells().every((cell) => cell.getAttribute("role") === "columnheader")).toBe(true);
  });
});

describe("the option follows its prop", () => {
  it("an equal value costs no commit, and no change reads rows", async () => {
    const { reads, again } = await mount();
    const readsBefore = reads.mock.calls.length;
    const publications = vi.fn();
    api.subscribe(publications);
    commits = 0;
    // Written inline: new objects, equal content.
    await again({
      columnGroups: columnGroups([
        { ...BANK, columns: [...BANK.columns] },
        { ...LEDGER, columns: [...LEDGER.columns] },
      ]),
    });
    expect(publications).not.toHaveBeenCalled();
    // The one of the page that renders.
    expect(commits).toBe(1);

    await again({ columnGroups: columnGroups([{ ...BANK, columns: ["date", "ref"] }]) });
    expect(headers()).toEqual(["Bank 2+2"]);
    await again({ columnGroups: columnGroups([{ ...BANK, header: "Statement" }]) });
    expect(headers()).toEqual(["Statement 2+3"]);
    await again({ columnGroups: undefined });
    expect(headers()).toEqual([]);
    expect(document.querySelector(".bmesh-header")!.getAttribute("role")).toBe("row");
    await again({ columnGroups: columnGroups([LEDGER]) });
    expect(headers()).toEqual(["Ledger 5+2"]);
    expect(reads.mock.calls.length).toBe(readsBefore);
  });

  it("a new `renderLabel` is drawn, without a publication", async () => {
    const groups = (count: number) =>
      columnGroups([{ ...BANK, renderLabel: () => `Bank ${count}` }, LEDGER]);
    const { again } = await mount({ columnGroups: groups(1) });
    const publications = vi.fn();
    api.subscribe(publications);
    await again({ columnGroups: groups(2) });
    expect(headers()[0]).toBe("Bank 2 2+3");
    expect(publications).not.toHaveBeenCalled();
  });

  it("no state and no view holds the groups", async () => {
    await mount();
    expect(JSON.stringify(api.getState())).not.toContain("bank");
  });
});

describe("what does not know the groups", () => {
  it("a state, a view and its token are those of a grid without them, and go back and forth", async () => {
    const read = () => ({
      state: api.getState(),
      view: api.getViewState(),
      token: encodeViewToken(api.getViewState()!),
    });
    const act1 = () => {
      act(() => void api.setColumnOrder(["item", "amount", "account", "ref"]));
      act(() => void api.setColumnPinning("date", "start"));
      act(() => void api.setColumnVisibility("note", false));
    };
    await mount({ columnGroups: undefined, viewState: viewState() });
    act1();
    const without = read();
    cleanup();
    await mount({ viewState: viewState() });
    act1();
    expect(read()).toEqual(without);
    const moved = headers();
    act(() => void api.resetViewState());
    expect(headers()).toEqual(["Bank 2+3", "Ledger 5+2"]);
    act(() => void api.applyViewState(without.view!));
    expect(headers()).toEqual(moved);
    act(() => void api.setColumnOrder(IDS));
    act(() => void api.applyState(without.state));
    expect(headers()).toEqual(moved);
  });

  it("`useColumnLayout` gives the same layout, and does not render for them", async () => {
    let renders = 0;
    let layout: unknown;
    const Reader = () => {
      renders += 1;
      layout = useColumnLayout(api);
      return null;
    };
    const { again } = await mount({ columnGroups: undefined });
    render(<Reader />);
    const before = { renders, layout };
    await again({ columnGroups: columnGroups([BANK]) });
    expect(headers()).toEqual(["Bank 2+3"]);
    expect(renders).toBe(before.renders);
    expect(layout).toBe(before.layout);
    act(() => void api.setColumnWidth("ref", 170));
    expect(renders).toBe(before.renders + 1);
  });
});

describe("ids that do not fit", () => {
  const ours = () => said.filter((text) => text.includes("column-groups"));

  it("an unknown column warns once, and the others have their header", async () => {
    const groups = () => columnGroups([{ ...BANK, columns: ["date", "nope", "ref"] }]);
    const { again } = await mount({ columnGroups: groups() });
    expect(headers()).toEqual(["Bank 2+2"]);
    await again({ columnGroups: groups() });
    act(() => void api.setColumnOrder(["ref", "date"]));
    await again({ columnGroups: columnGroups([{ ...LEDGER, columns: ["nope", "account"] }]) });
    expect(ours()).toEqual([
      '[bmesh] column-groups: the group "bank" names "nope", which is no column.',
    ]);
  });

  it("warns when no group has a column at all", async () => {
    await mount({ columnGroups: columnGroups([{ id: "x", columns: ["nope"] }]) });
    expect(ours()).toHaveLength(1);
    expect(document.querySelector(".bmesh-header-groups")).toBeNull();
  });

  it("a column in two groups stays in the first, and warns once", async () => {
    await mount({
      columnGroups: columnGroups([BANK, { ...LEDGER, columns: ["amount", "account"] }]),
    });
    expect(headers()).toEqual(["Bank 2+3", "Ledger 5+1"]);
    expect(ours()).toEqual([
      '[bmesh] column-groups: the column "amount" is in "bank" and in "ledger"; the first counts.',
    ]);
  });

  it("says nothing of a hidden column", async () => {
    await mount();
    act(() => void api.setColumnVisibility("ref", false));
    expect(ours()).toEqual([]);
  });
});

describe("keys (INV-12)", () => {
  const stops = (): Element[] =>
    [...document.querySelectorAll<HTMLElement>(".bmesh *")].filter((el) => el.tabIndex >= 0);
  /** The focused header: the id of the column, or of the run of the group. */
  const at = (): string => {
    const { bmeshColumnId = "" } = (document.activeElement as HTMLElement).dataset;
    expect(stops()).toEqual([document.activeElement]);
    return bmeshColumnId.replace("bmesh:group:", "");
  };
  const press = (key: string, more: KeyboardEventInit = {}): string => {
    act(() => void fireEvent.keyDown(document.activeElement!, { key, ...more }));
    return at();
  };
  const start = async (id: string, options: Partial<UseGridApiOptions<Row>> = {}) => {
    const t = await mount(options);
    expect(stops()).toEqual([header("item")]); // the first column header, as without groups
    act(() => header(id).focus());
    return t;
  };

  it("up to the group, across the groups, down to a column of it", async () => {
    await start("ref");
    expect(press("ArrowUp")).toBe("bank:0");
    expect(press("ArrowUp")).toBe("bank:0");
    expect(press("ArrowLeft")).toBe("bank:0");
    expect(press("ArrowRight")).toBe("ledger:0");
    expect(press("ArrowRight")).toBe("ledger:0");
    expect(press("ArrowDown")).toBe("account");
    expect(press("ArrowUp")).toBe("ledger:0");
    expect(press("Home")).toBe("bank:0");
    expect(press("End")).toBe("ledger:0");
    expect(press("PageDown")).toBe("account");
  });

  it("stays on a column without a group", async () => {
    await start("item");
    expect(press("ArrowUp")).toBe("item");
    expect(press("ArrowRight")).toBe("date");
  });

  it("right to left the arrows go the other way", async () => {
    await start("ref");
    document.querySelector(".bmesh-root")!.setAttribute("dir", "rtl");
    press("ArrowUp");
    expect(press("ArrowLeft")).toBe("ledger:0");
    expect(press("ArrowRight")).toBe("bank:0");
  });

  it("down goes to the first column that is in view", async () => {
    await start("date");
    const scroller = document.querySelector<HTMLElement>(".bmesh-viewport")!;
    act(() => void api.setViewport({ containerWidth: 250 }));
    press("ArrowUp");
    // `date` starts at 100 and is cut off at 120; `ref` starts at 200.
    scroller.scrollLeft = 120;
    expect(press("ArrowDown")).toBe("ref");
    press("ArrowUp");
    // Nothing of the group starts between 310 and 350: `amount` fills that.
    act(() => void api.setViewport({ containerWidth: 40 }));
    scroller.scrollLeft = 310;
    expect(press("ArrowDown")).toBe("amount");
  });

  it("a group out of view is scrolled in, all of it where there is room", async () => {
    await start("date");
    const scroller = document.querySelector<HTMLElement>(".bmesh-viewport")!;
    // happy-dom lays nothing out: the room of the main columns is 250, and each header as wide as it says.
    const own = (name: "clientWidth" | "offsetWidth", read: (element: HTMLElement) => number) =>
      vi.spyOn(HTMLElement.prototype, name, "get").mockImplementation(function (this: HTMLElement) {
        return read(this);
      });
    own("clientWidth", ({ className }) => (className === "bmesh-header-main" ? 250 : 0));
    own("offsetWidth", ({ style }) => Number.parseFloat(style.width) || 0);
    press("ArrowUp");
    press("ArrowRight");
    expect(scroller.scrollLeft).toBe(350); // its end, at 600
    press("ArrowLeft");
    expect(scroller.scrollLeft).toBe(100); // wider than the view: its start
    // The headers of the columns go by the same rule, with groups and without.
    press("ArrowDown");
    for (const id of ["ref", "amount", "account"]) expect(press("ArrowRight")).toBe(id);
    expect(scroller.scrollLeft).toBe(250);
    for (const id of ["amount", "ref", "date", "item"]) expect(press("ArrowLeft")).toBe(id);
    expect(scroller.scrollLeft).toBe(0);
  });

  it("Enter and a click do nothing, and modifiers no move between groups", async () => {
    const { reads } = await start("ref");
    const readsBefore = reads.mock.calls.length;
    press("ArrowUp");
    expect(press("Enter")).toBe("bank:0");
    act(() => void fireEvent.click(document.activeElement!));
    expect(at()).toBe("bank:0");
    expect(press("ArrowRight", { shiftKey: true })).toBe("bank:0");
    expect(press("ArrowRight", { ctrlKey: true })).toBe("bank:0");
    expect(reads.mock.calls.length).toBe(readsBefore);
    expect(api.getState().sort ?? []).toEqual([]);
  });

  it("a key in a control of a column header is that of the control", async () => {
    await start("ref");
    const handle = header("ref").querySelector<HTMLElement>("[data-bmesh-resize-handle]")!;
    act(() => handle.focus());
    act(() => void fireEvent.keyDown(handle, { key: "ArrowUp" }));
    expect(document.activeElement).toBe(handle);
  });

  it("the focus stays on its group when the columns change", async () => {
    await start("ref");
    press("ArrowUp");
    act(() => void api.setColumnOrder(["item", "amount", "account", "ref", "date"]));
    await act(async () => settleReal());
    expect(at()).toBe("bank:0");
    expect(press("ArrowDown")).toBe("amount");
  });

  it("the focus stays in the grid when the group goes away", async () => {
    await start("ref");
    press("ArrowUp");
    for (const id of BANK.columns) act(() => void api.setColumnVisibility(id, false));
    await act(async () => settleReal());
    expect(document.querySelector(".bmesh")!.contains(document.activeElement)).toBe(true);
    expect(stops()).toHaveLength(1);
  });
});
