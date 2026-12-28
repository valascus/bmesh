// @vitest-environment happy-dom

// `locale`, `messages`, the pinned rows and the row formats follow their props, without a read.
import { InMemoryAdapter, type Adapter, type CreateGridOptions, type GridApi } from "@bmesh/core";
import { act, cleanup, render } from "@testing-library/react";
import { useSyncExternalStore, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BMesh } from "../components/bmesh";
import { settleReal, testGetRowId } from "./test-adapters";
import { stubViewportSize, type ViewportStub } from "./test-viewport";
import { useGridApi, type UseGridApiOptions } from "./use-grid-api";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

interface Row {
  id: string;
  amount: number;
}

const rows: Row[] = [{ id: "1", amount: 1234.5 }];

const make = (pinned: Pick<CreateGridOptions<Row>, "pinnedTop" | "pinnedBottom"> = {}) => {
  const inner = new InMemoryAdapter<Row>({
    rows,
    columns: [
      { id: "id", field: "id", type: "string" },
      { id: "amount", field: "amount", type: "number" },
    ],
    getRowId: testGetRowId,
    ...pinned,
  });
  const stats = { reads: 0 };
  const adapter: Adapter<Row> = {
    capabilities: inner.capabilities,
    columns: inner.columns,
    getRows(query, ctx) {
      stats.reads += 1;
      return inner.getRows(query, ctx);
    },
  };
  return { adapter, stats };
};

let viewport: ViewportStub;
beforeEach(() => {
  viewport = stubViewportSize(400, 600);
});
afterEach(() => {
  cleanup();
  viewport.restore();
  vi.restoreAllMocks();
});

const settle = () => act(async () => settleReal());

/** The grid, its options of this test, and how often it published since `count` was called. */
const mount = async (
  props: Partial<UseGridApiOptions<Row>> = {},
  pinned: Pick<CreateGridOptions<Row>, "pinnedTop" | "pinnedBottom"> = {},
) => {
  const { adapter, stats } = make(pinned);
  let api!: GridApi<Row>;
  const Probe = (next: Partial<UseGridApiOptions<Row>>): ReactNode => {
    api = useGridApi<Row>({ adapter, getRowId: testGetRowId, ...next });
    return <BMesh<Row> api={api} aria-label="Rows" />;
  };
  const view = render(<Probe {...props} />);
  await settle();
  let publications = 0;
  api.subscribe(() => (publications += 1));
  const reads = stats.reads;
  return {
    api,
    set: async (next: Partial<UseGridApiOptions<Row>>) => {
      view.rerender(<Probe {...next} />);
      await settle();
    },
    publications: () => publications,
    newReads: () => stats.reads - reads,
    text: () => view.container.textContent ?? "",
    cell: () => view.container.querySelector('[role="gridcell"][data-bmesh-column-id="amount"]'),
    rows: () => [...view.container.querySelectorAll<HTMLElement>('[role="row"]')],
    view,
  };
};

describe("locale and messages follow their props", () => {
  it("shows the new locale and words, without a read", async () => {
    const grid = await mount({ locale: "en-US" });
    expect(grid.cell()?.textContent).toBe("1,234.5");
    await grid.set({ locale: "de-DE", messages: { "footer.count": "{count} Zeilen" } });
    expect(grid.cell()?.textContent).toBe("1.234,5");
    expect(grid.api.getSnapshot().locale).toBe("de-DE");
    expect(grid.api.getSnapshot().messages).toEqual({ "footer.count": "{count} Zeilen" });
    expect(grid.newReads()).toBe(0);
  });

  it("goes back to the default when the prop is left out", async () => {
    const grid = await mount({ locale: "de-DE", messages: { "grid.loading": "x" } });
    await grid.set({});
    expect(grid.cell()?.textContent).toBe("1,234.5");
    expect(grid.api.getSnapshot().messages).toEqual({});
  });

  it("an inline object with the same words changes and publishes nothing", async () => {
    const words = () => ({
      "grid.loading": "x",
      "footer.count": { one: "{count} row", other: "{count} rows" },
    });
    const grid = await mount({ locale: "en-US", messages: words() });
    const setMessages = vi.spyOn(grid.api, "setMessages");
    const setLocale = vi.spyOn(grid.api, "setLocale");
    for (let i = 0; i < 3; i += 1) await grid.set({ locale: "en-US", messages: words() });
    expect(setMessages).not.toHaveBeenCalled();
    expect(setLocale).not.toHaveBeenCalled();
    expect(grid.publications()).toBe(0);
  });

  it("keeps what the app set itself until the prop changes", async () => {
    const grid = await mount({ locale: "en-US" });
    act(() => void grid.api.setLocale("de-DE"));
    await grid.set({ locale: "en-US" });
    expect(grid.api.getSnapshot().locale).toBe("de-DE");
    await grid.set({ locale: "en-GB" });
    expect(grid.api.getSnapshot().locale).toBe("en-GB");
  });

  it("the footer says the new words", async () => {
    const { adapter } = make();
    const Probe = ({ word }: { word: string }) => (
      <BMesh<Row>
        adapter={adapter}
        getRowId={testGetRowId}
        aria-label="Rows"
        footer="count"
        messages={{ "footer.count": `{count} ${word}` }}
      />
    );
    const view = render(<Probe word="rows" />);
    await settle();
    expect(view.container.querySelector(".bmesh-footer")?.textContent).toBe("1 rows");
    view.rerender(<Probe word="Zeilen" />);
    await settle();
    expect(view.container.querySelector(".bmesh-footer")?.textContent).toBe("1 Zeilen");
  });
});

describe("pinned rows follow their props", () => {
  const top = { id: "top", amount: 1 };
  const bottom = { id: "bottom", amount: 2 };
  const pinnedIds = (api: GridApi<Row>) => [
    api.getSnapshot().pinnedTop.map((row) => row.id),
    api.getSnapshot().pinnedBottom.map((row) => row.id),
  ];

  it("come, change and go, without a read, around the adapter's rows", async () => {
    const grid = await mount(
      {},
      {
        pinnedTop: [{ id: "a-top", amount: 0 }],
        pinnedBottom: [{ id: "a-bottom", amount: 0 }],
      },
    );
    await grid.set({ pinnedTop: [top], pinnedBottom: [bottom] });
    expect(pinnedIds(grid.api)).toEqual([
      ["top", "a-top"],
      ["a-bottom", "bottom"],
    ]);
    expect(grid.text()).toContain("top");
    await grid.set({ pinnedTop: [{ id: "top", amount: 77 }] });
    expect(grid.api.getSnapshot().pinnedTop[0]!.amount).toBe(77);
    expect(pinnedIds(grid.api)).toEqual([["top", "a-top"], ["a-bottom"]]);
    await grid.set({});
    expect(pinnedIds(grid.api)).toEqual([["a-top"], ["a-bottom"]]);
    expect(grid.newReads()).toBe(0);
  });

  it("a new date of the same moment is no change", async () => {
    const options = () => ({ pinnedTop: [{ ...top, on: new Date(0) } as Row] });
    const grid = await mount(options());
    await grid.set(options());
    expect(grid.publications()).toBe(0);
  });

  it("a new array of equal rows publishes nothing", async () => {
    const grid = await mount({ pinnedTop: [{ ...top }], pinnedBottom: [bottom] });
    for (let i = 0; i < 3; i += 1)
      await grid.set({ pinnedTop: [{ ...top }], pinnedBottom: [bottom] });
    expect(grid.publications()).toBe(0);
  });
});

describe("row formats follow their props", () => {
  const dataRow = (grid: Awaited<ReturnType<typeof mount>>) =>
    grid.rows().find((row) => row.dataset.bmeshRowId === "1")!;

  it("class, rules and style change on the rows on screen, without a read", async () => {
    const grid = await mount({ pinnedTop: [{ id: "top", amount: 1 }] });
    await grid.set({
      pinnedTop: [{ id: "top", amount: 1 }],
      rowClassName: "a",
      rowClassRules: { big: (row) => row.amount > 100 },
      rowStyle: { color: "rgb(255, 0, 0)" },
    });
    expect(dataRow(grid).className).toContain("a");
    expect(dataRow(grid).classList.contains("big")).toBe(true);
    expect(dataRow(grid).style.color).toBe("rgb(255, 0, 0)");
    await grid.set({ pinnedTop: [{ id: "top", amount: 1 }], rowClassName: () => "b" });
    expect(dataRow(grid).classList.contains("b")).toBe(true);
    expect(dataRow(grid).classList.contains("big")).toBe(false);
    expect(dataRow(grid).style.color).toBe("");
    await grid.set({});
    expect(dataRow(grid).classList.contains("b")).toBe(false);
    expect(grid.newReads()).toBe(0);
  });

  it("an inline object with the same content publishes nothing", async () => {
    const big = (row: Row) => row.amount > 100;
    const options = () => ({ rowClassRules: { big }, rowStyle: { color: "red" } });
    const grid = await mount(options());
    for (let i = 0; i < 3; i += 1) await grid.set(options());
    expect(grid.publications()).toBe(0);
  });
});

describe("an option written inline does not make a circle", () => {
  /** A component that renders with each publication, and writes its options inline. */
  const mountListener = async (options: () => Partial<UseGridApiOptions<Row>>) => {
    const { adapter } = make();
    let renders = 0;
    const Probe = ({ word }: { word: string }): ReactNode => {
      const api = useGridApi<Row>({ adapter, getRowId: testGetRowId, ...options() });
      useSyncExternalStore(api.subscribe, api.getSnapshot);
      renders += 1;
      return <BMesh<Row> api={api} aria-label={word} />;
    };
    const view = render(<Probe word="a" />);
    await settle();
    return {
      view,
      again: async () => {
        renders = 0;
        view.rerender(<Probe word="b" />);
        await settle();
        return renders;
      },
    };
  };

  it("with a row rule, which still follows", async () => {
    let name = "first";
    const grid = await mountListener(() => {
      const own = name;
      return { rowClassName: () => own, pinnedTop: [{ id: "top", amount: 1 }] };
    });
    expect(await grid.again()).toBeLessThan(4);
    name = "second";
    await grid.again();
    for (const row of ['[data-bmesh-row-id="1"]', '[data-bmesh-pinned-row-id="top"]']) {
      expect(grid.view.container.querySelector(row)?.classList.contains("second")).toBe(true);
    }
  });

  it("columns that are instances of a class, made anew with the same members, change nothing", async () => {
    class Look {
      readonly id = "amount";
      readonly width = 200;
    }
    const grid = await mount({ columns: [new Look()] });
    for (let i = 0; i < 3; i += 1) await grid.set({ columns: [new Look()] });
    expect(grid.publications()).toBe(0);
  });

  it("pinned rows whose instances alone are others are shown, without a publication", async () => {
    class Money {
      constructor(readonly units: number) {}
      valueOf(): number {
        return this.units;
      }
    }
    const options = (units: number) => ({
      pinnedTop: [{ id: "top", amount: new Money(units) } as unknown as Row],
    });
    const grid = await mount(options(1));
    await grid.set(options(777));
    expect(grid.publications()).toBe(0);
    expect(Number(grid.api.getSnapshot().pinnedTop[0]!.amount)).toBe(777);
    expect(grid.view.container.querySelector("[data-bmesh-pinned-row-id]")!.textContent).toContain(
      "777",
    );
  });

  it("with pinned rows that hold a date and an instance of a class", async () => {
    class Money {
      constructor(readonly units: number) {}
    }
    const grid = await mountListener(() => ({
      pinnedTop: [{ id: "top", amount: 1, on: new Date(0), price: new Money(1) } as Row],
    }));
    expect(await grid.again()).toBeLessThan(4);
  });
});
