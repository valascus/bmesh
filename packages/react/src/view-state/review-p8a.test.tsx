// @vitest-environment happy-dom
/** Review of P8-a: each test fails on land/p8-a at 2026-12-23 and says what should happen. */
import { act, cleanup, render } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  InMemoryAdapter,
  encodeViewState,
  viewState,
  type GridApi,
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
  orders.push(view.columns.order.join());
  usePersistedViewState(storage, view);
  return <BMesh api={api} aria-label="Items" />;
};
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

describe("review P8-a: what the page remembers", () => {
  it("R6 stored text with a bigint does not crash the page at every load", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    localStorage.setItem(
      KEY,
      `{"version":1,"filters":{"amount":{"op":"gte","value":{"$bmeshBigInt":"10"}}}}`,
    );
    const page = <Page storage={createLocalStorageViewStorage(KEY)} adapter={makeAdapter()} />;
    expect(() => render(page)).not.toThrow();
  });

  it("R11 a row height of 0.05 px does not mount every row", async () => {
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

  it("R12 columns that come later do not replace the stored view: the user changed nothing", async () => {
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
