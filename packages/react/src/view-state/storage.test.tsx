// @vitest-environment happy-dom
import { act, cleanup, render } from "@testing-library/react";
import { StrictMode, type ReactElement } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  InMemoryAdapter,
  encodeViewState,
  ok,
  viewState,
  type GridApi,
  type GridError,
  type ViewState,
} from "@bmesh/core";
import { BMesh } from "../components/bmesh";
import { useGridApi } from "../hooks/use-grid-api";
import { useViewState } from "../hooks/use-view-state";
import { createLocalStorageViewStorage, usePersistedViewState, type ViewStorage } from "./storage";

interface Row {
  id: string;
  amount: number;
}
const getRowId = (row: Row): string => row.id;
const makeAdapter = () => {
  const adapter = new InMemoryAdapter<Row>({
    rows: Array.from({ length: 5 }, (_, i) => ({ id: `r${i}`, amount: i })),
    columns: [
      { id: "id", field: "id", type: "string" },
      { id: "amount", field: "amount", type: "number" },
    ],
    getRowId,
  });
  return Object.assign(adapter, { asked: vi.spyOn(adapter, "getRows") });
};
const KEY = "items-v1";
const saved = (patch: Partial<ViewState> = {}): ViewState => ({
  version: 1,
  columns: { order: ["amount", "id"], widths: {}, hidden: [], pinned: {} },
  sort: [{ columnId: "amount", direction: "desc" }],
  groupBy: [],
  filters: {},
  ...patch,
});
const stored = (): ViewState | null =>
  JSON.parse(localStorage.getItem(KEY) ?? "null") as ViewState | null;

let api: GridApi<Row>;
/** The header of every render, in order. */
let orders: string[];
const Page = ({
  storage,
  adapter,
}: {
  storage: ViewStorage<ViewState>;
  adapter: InMemoryAdapter<Row>;
}): ReactElement => {
  api = useGridApi<Row>({
    adapter,
    getRowId,
    deferUntilSized: false,
    viewState: viewState({ initial: storage.load }),
  });
  const { viewState: view } = useViewState(api);
  orders.push(view!.columns.order.join());
  usePersistedViewState(storage, view);
  return <BMesh api={api} aria-label="Items" />;
};
const sort = (direction: "asc" | "desc"): void =>
  void act(() => void api.setSort([{ field: "amount", direction }]));

/** This environment has no storage of its own. */
class MemoryStorage {
  readonly #items = new Map<string, string>();
  getItem(key: string): string | null {
    return this.#items.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.#items.set(key, value);
  }
}

beforeEach(() => {
  vi.stubGlobal("localStorage", new MemoryStorage());
  orders = [];
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("T-VS-14 a view that the page remembers", () => {
  it("no flash of the default view, and the first request has the stored one, also under StrictMode", async () => {
    localStorage.setItem(KEY, encodeViewState(saved()));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const adapter = makeAdapter();
    const storage = createLocalStorageViewStorage(KEY);
    const load = vi.spyOn(MemoryStorage.prototype, "getItem");
    const page = <Page storage={storage} adapter={adapter} />;
    const { rerender } = render(page, { wrapper: StrictMode });
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(new Set(orders)).toEqual(new Set(["amount,id"]));
    expect(adapter.asked).toHaveBeenCalledTimes(1);
    expect(adapter.asked.mock.calls[0]![0].sort).toEqual([{ field: "amount", direction: "desc" }]);
    const reads = load.mock.calls.length;
    rerender(<Page storage={storage} adapter={adapter} />);
    expect(load).toHaveBeenCalledTimes(reads);
    expect(warn).not.toHaveBeenCalled();
  });

  it("is written once the changes stop, not for the first render, nor when it is changed back", async () => {
    const storage = createLocalStorageViewStorage(KEY);
    const save = vi.spyOn(storage, "save");
    render(<Page storage={storage} adapter={makeAdapter()} />, { wrapper: StrictMode });
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(save).not.toHaveBeenCalled();
    sort("asc");
    await act(() => vi.advanceTimersByTimeAsync(200));
    sort("desc");
    await act(() => vi.advanceTimersByTimeAsync(299));
    expect(save).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(save).toHaveBeenCalledTimes(1);
    expect(stored()!.sort).toEqual([{ columnId: "amount", direction: "desc" }]);
    sort("asc");
    sort("desc");
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("a page that closes or goes within the 300 ms has saved, and the next grid opens with it", async () => {
    const storage = createLocalStorageViewStorage(KEY);
    const first = render(<Page storage={storage} adapter={makeAdapter()} />);
    sort("asc");
    act(() => void window.dispatchEvent(new Event("pagehide")));
    expect(stored()!.sort[0]!.direction).toBe("asc");
    sort("desc");
    // Another grid of the same page is made before the first one is gone.
    const adapter = makeAdapter();
    first.rerender(<Page key="next" storage={storage} adapter={adapter} />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(adapter.asked.mock.calls[0]![0].sort).toEqual([{ field: "amount", direction: "desc" }]);
    sort("asc");
    first.unmount();
    expect(stored()!.sort[0]!.direction).toBe("asc");
  });

  it("two tabs: the one that only looks writes nothing, of two that change the last one wins", async () => {
    // A tab has a storage object of its own.
    const [mine, other] = [createLocalStorageViewStorage(KEY), createLocalStorageViewStorage(KEY)];
    const looking = render(<Page storage={mine} adapter={makeAdapter()} />);
    other.save(saved());
    looking.unmount();
    expect(stored()!.columns.order).toEqual(["amount", "id"]);
    render(<Page storage={mine} adapter={makeAdapter()} />);
    expect(orders.at(-1)).toBe("amount,id");
    other.save(saved({ sort: [] }));
    sort("asc");
    await act(() => vi.advanceTimersByTimeAsync(300));
    expect(stored()!.sort).toEqual([{ columnId: "amount", direction: "asc" }]);
  });

  it("a storage that is full or forbidden (E-101), or holds garbage: the default view, and it says so once", async () => {
    const adapter = makeAdapter();
    const errors: GridError[] = [];
    const storage = createLocalStorageViewStorage(KEY, undefined, {
      onError: (error) => errors.push(error),
    });
    for (const garbage of ["{", "null", '{"version":9}', encodeViewState(saved()).slice(0, 40)]) {
      localStorage.setItem(KEY, garbage);
      expect(storage.load()).toBeUndefined();
    }
    expect(errors.map(({ kind }) => kind)).toEqual(Array(4).fill("validation"));

    const refuse = (): never => {
      throw new DOMException("no", "QuotaExceededError");
    };
    vi.spyOn(MemoryStorage.prototype, "getItem").mockImplementation(refuse);
    vi.spyOn(MemoryStorage.prototype, "setItem").mockImplementation(refuse);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    render(<Page storage={createLocalStorageViewStorage(KEY)} adapter={adapter} />);
    sort("asc");
    await act(() => vi.advanceTimersByTimeAsync(1000));
    sort("desc");
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(orders.at(-1)).toBe("id,amount");
    expect(warn.mock.calls.map(([message]) => message as string)).toEqual([
      `[bmesh] The view "${KEY}" could not be read.`,
      `[bmesh] The view "${KEY}" could not be saved.`,
    ]);
  });

  it("the page state of an app: its own codec, and an object that is new with every render", async () => {
    const storage = createLocalStorageViewStorage<{ layout: string }>(KEY, {
      encode: ({ layout }) => layout,
      decode: (layout) => ok({ layout }),
    });
    const save = vi.spyOn(storage, "save");
    const Shell = ({ layout }: { layout: string }) => {
      usePersistedViewState(storage, { layout }, { debounceMs: 50 });
      return null;
    };
    const { rerender } = render(<Shell layout="split" />);
    rerender(<Shell layout="split" />);
    rerender(<Shell layout="stack" />);
    rerender(<Shell layout="stack" />);
    await act(() => vi.advanceTimersByTimeAsync(50));
    expect(save).toHaveBeenCalledTimes(1);
    expect(storage.load()).toEqual({ layout: "stack" });
  });

  /** Renders on a "server", hydrates, and returns what React could not match. */
  const hydrate = async (storage: ViewStorage<ViewState>): Promise<readonly string[]> => {
    const onServer = vi.spyOn(globalThis, "window", "get").mockReturnValue(undefined as never);
    const html = renderToString(<Page storage={storage} adapter={makeAdapter()} />);
    onServer.mockRestore();
    const root = document.createElement("div");
    root.innerHTML = html;
    document.body.append(root);
    const mismatches: string[] = [];
    const adapter = makeAdapter();
    let app!: ReturnType<typeof hydrateRoot>;
    await act(async () => {
      app = hydrateRoot(root, <Page storage={storage} adapter={adapter} />, {
        onRecoverableError: (error) => mismatches.push(String(error)),
      });
    });
    expect(adapter.asked).toHaveBeenCalledTimes(1);
    act(() => app.unmount());
    root.remove();
    return mismatches;
  };

  it("server rendering: nothing is read or written there, and the browser opens the stored view", async () => {
    const storage = createLocalStorageViewStorage(KEY);
    expect(await hydrate(storage)).toEqual([]);
    expect(orders[0]).toBe("id,amount");

    // The server cannot know the view: React makes the grid again in the browser, with one request.
    localStorage.setItem(KEY, encodeViewState(saved()));
    orders = [];
    expect(await hydrate(storage)).toHaveLength(1);
    expect([orders[0], orders.at(-1)]).toEqual(["id,amount", "amount,id"]);

    // A storage that the server can read too (a cookie) has no such step.
    orders = [];
    expect(await hydrate({ load: () => saved(), save() {} })).toEqual([]);
    expect(new Set(orders)).toEqual(new Set(["amount,id"]));
  });
});

describe("what the page remembers, and what it leaves alone", () => {
  it("T-VS-24 stored text with a bigint does not crash the page at every load", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    localStorage.setItem(
      KEY,
      `{"version":1,"filters":{"amount":{"op":"gte","value":{"$bmeshBigInt":"10"}}}}`,
    );
    const page = <Page storage={createLocalStorageViewStorage(KEY)} adapter={makeAdapter()} />;
    expect(() => render(page)).not.toThrow();
  });

  it("T-VS-29 a row height of 0.05 px does not mount every row", async () => {
    localStorage.setItem(KEY, `{"version":1,"density":{"rowHeight":0.05}}`);
    const adapter = new InMemoryAdapter<Row>({
      rows: Array.from({ length: 2_000 }, (_, i) => ({ id: `r${i}`, amount: i })),
      columns: makeAdapter().columns,
      getRowId,
    });
    const { container } = render(
      <Page storage={createLocalStorageViewStorage(KEY)} adapter={adapter} />,
    );
    act(() => void api.setViewport({ containerHeight: 600, containerWidth: 800 }));
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(container.querySelectorAll('[role="row"]').length).toBeLessThan(500);
  });

  it("T-VS-30 columns that come later do not replace the stored view: the user changed nothing", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    localStorage.setItem(
      KEY,
      encodeViewState(saved({ filters: { amount: { op: "gte", value: 3 } } })),
    );
    const before = stored();
    const storage = createLocalStorageViewStorage(KEY);
    const early = new InMemoryAdapter<Row>({
      rows: [],
      columns: [{ id: "id", field: "id", type: "string" }],
      getRowId,
    });
    const { rerender } = render(<Page storage={storage} adapter={early} />);
    rerender(<Page storage={storage} adapter={makeAdapter()} />);
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(stored()).toEqual(before);
  });
});
