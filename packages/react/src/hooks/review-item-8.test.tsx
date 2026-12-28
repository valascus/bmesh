// @vitest-environment happy-dom

// Review of item 8: each test here fails on what the review found.
import { InMemoryAdapter, type GridApi } from "@bmesh/core";
import { act, cleanup, render } from "@testing-library/react";
import { useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BMesh } from "../components/bmesh";
import { settleReal, testGetRowId, testRows, type TestRow } from "./test-adapters";
import { stubViewportSize, type ViewportStub } from "./test-viewport";
import { useColumnLayout } from "./use-column-layout";
import { useGridApi, type UseGridApiOptions } from "./use-grid-api";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

let viewport: ViewportStub;
beforeEach(() => {
  viewport = stubViewportSize(400, 600);
});
afterEach(() => {
  cleanup();
  viewport.restore();
  vi.restoreAllMocks();
});

const settle = (ms?: number) => act(async () => settleReal(ms));
const makeAdapter = () =>
  new InMemoryAdapter<TestRow>({
    rows: testRows,
    columns: [{ id: "amount", field: "amount", type: "number" }],
    getRowId: testGetRowId,
  });
type Options = Partial<UseGridApiOptions<TestRow>>;

describe("a change in the task of another one arrives", () => {
  it("pinned rows that a layout effect works out for the new locale", async () => {
    const adapter = makeAdapter();
    let api!: GridApi<TestRow>;
    const Page = ({ locale }: { locale: string }): ReactNode => {
      const [total, setTotal] = useState(0);
      useLayoutEffect(() => setTotal(locale === "de-DE" ? 2 : 1), [locale]);
      api = useGridApi<TestRow>({
        adapter,
        getRowId: testGetRowId,
        locale,
        pinnedBottom: [{ id: "total", amount: total }],
      });
      return <BMesh<TestRow> api={api} aria-label="Rows" />;
    };
    const view = render(<Page locale="en-US" />);
    await settle();
    view.rerender(<Page locale="de-DE" />);
    await settle();
    expect(api.getSnapshot().pinnedBottom.map((row) => row.amount)).toEqual([2]);
  });

  it("messages that are set right after the locale", async () => {
    const adapter = makeAdapter();
    let api!: GridApi<TestRow>;
    let set!: (next: Options) => void;
    const Page = (): ReactNode => {
      const [options, setOptions] = useState<Options>({ locale: "en-US" });
      set = setOptions;
      api = useGridApi<TestRow>({ adapter, getRowId: testGetRowId, ...options });
      return <BMesh<TestRow> api={api} aria-label="Rows" />;
    };
    render(<Page />);
    await settle();
    await act(async () => {
      flushSync(() => set({ locale: "de-DE" }));
      flushSync(() => set({ locale: "de-DE", messages: { "grid.loading": "Lädt" } }));
    });
    await settle();
    expect(api.getSnapshot().messages).toEqual({ "grid.loading": "Lädt" });
  });
});

describe("a render of the page is no publication of the grid", () => {
  it("100 renders with an inline row rule that says the same", async () => {
    const adapter = makeAdapter();
    let api!: GridApi<TestRow>;
    const Page = ({ label }: { label: string }): ReactNode => {
      api = useGridApi<TestRow>({ adapter, getRowId: testGetRowId, rowClassName: () => "a" });
      return <BMesh<TestRow> api={api} aria-label={label} />;
    };
    const view = render(<Page label="0" />);
    await settle();
    let publications = 0;
    api.subscribe(() => (publications += 1));
    for (let i = 1; i <= 100; i += 1) await act(async () => view.rerender(<Page label={`${i}`} />));
    expect(publications).toBe(0);
  });
});

describe("a renderer reads the newest state", () => {
  it("also one that a layout effect set (passes: a fix of the circle must keep it)", async () => {
    const adapter = makeAdapter();
    const Page = ({ word }: { word: string }): ReactNode => {
      const [shown, setShown] = useState("");
      useLayoutEffect(() => setShown(word), [word]);
      const api = useGridApi<TestRow>({
        adapter,
        getRowId: testGetRowId,
        columns: [{ id: "amount", renderCell: () => <b>{shown}</b> }],
      });
      return <BMesh<TestRow> api={api} aria-label="Rows" />;
    };
    const view = render(<Page word="one" />);
    await settle();
    view.rerender(<Page word="two" />);
    await settle();
    expect(view.container.querySelector("b")?.textContent).toBe("two");
  });
});

describe("an option written inline makes no circle", () => {
  /**
   * Renders of a page that writes `options` inline and `use`s the grid, for 300 ms after a render of it. With
   * `goal` it waits for more than so many instead: a busy computer draws fewer in the same time.
   */
  const rendersOf = async (
    options: () => Options,
    use: (api: GridApi<TestRow>) => void,
    goal?: number,
  ) => {
    const adapter = makeAdapter();
    let renders = 0;
    let last: Options = {};
    const Page = ({ label }: { label: string }): ReactNode => {
      renders += 1;
      if (renders < 200) last = options(); // then it stands still, so that the test ends
      const api = useGridApi<TestRow>({ adapter, getRowId: testGetRowId, ...last });
      use(api);
      return <BMesh<TestRow> api={api} aria-label={label} />;
    };
    const view = render(<Page label="a" />);
    await settle();
    // Not in `act`, which holds back what a page renders later.
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
    renders = 0;
    flushSync(() => view.rerender(<Page label="b" />));
    if (goal === undefined) await settleReal(300);
    else await vi.waitFor(() => expect(renders).toBeGreaterThan(goal), { timeout: 4000 });
    vi.unstubAllGlobals();
    return renders;
  };
  /** A page that hears of the grid later: a throttle, a frame, a transition. */
  const useLater = (api: GridApi<TestRow>): void => {
    const [, setSeen] = useState<unknown>();
    useEffect(() => api.subscribe(() => void setTimeout(() => setSeen(api.getSnapshot()))), [api]);
  };

  it("a row rule, on a page that hears of the grid a moment later", async () => {
    expect(await rendersOf(() => ({ rowClassName: () => "a" }), useLater)).toBeLessThan(6);
  });

  it("a cell renderer, on a page that reads the column layout", async () => {
    const columns = () => ({ columns: [{ id: "amount", renderCell: () => <b>x</b> }] });
    expect(await rendersOf(columns, useColumnLayout)).toBeLessThan(6);
  });

  // Changed after the review: each render of such a page starts a task of its own, and nothing tells it
  // from a page that renders for a reason of its own. It goes on as before item 8, and development names it.
  it("a cell renderer, on a page that hears of the grid a moment later: the console says once", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const columns = () => ({ columns: [{ id: "amount", renderCell: () => <b>x</b> }] });
    expect(await rendersOf(columns, useLater, 30)).toBeGreaterThan(30);
    const said = warn.mock.calls.filter(([text]) => String(text).includes("columns are new"));
    expect(said).toHaveLength(1);
  });
});

describe("a header with its own label", () => {
  it("still says its place among the sorts", async () => {
    const adapter = new InMemoryAdapter<TestRow>({
      rows: testRows,
      columns: [
        { id: "id", field: "id", type: "string", header: "Id" },
        { id: "amount", field: "amount", type: "number", header: "Amount" },
      ],
      getRowId: testGetRowId,
    });
    const Page = ({ own }: { own: boolean }): ReactNode => {
      const api = useGridApi<TestRow>({
        adapter,
        getRowId: testGetRowId,
        columns: own ? [{ id: "amount", renderHeaderLabel: () => <i>€</i> }] : [],
        initialState: {
          sort: [
            { field: "id", direction: "asc" },
            { field: "amount", direction: "desc" },
          ],
        },
      });
      return <BMesh<TestRow> api={api} aria-label="Rows" />;
    };
    const view = render(<Page own={false} />);
    await settle();
    const name = { name: /Amount.*Sort priority 2/ };
    expect(view.queryByRole("columnheader", name)).not.toBeNull();
    view.rerender(<Page own />);
    await settle();
    expect(view.queryByRole("columnheader", name)).not.toBeNull();
  });
});
