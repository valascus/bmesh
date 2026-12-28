// @vitest-environment happy-dom
/** INV-2, INV-5: an entry of the URL that is broken, or older than the grid, and a click for a second sort. */
import { act, cleanup, fireEvent, render, renderHook } from "@testing-library/react";
import {
  createGrid,
  InMemoryAdapter,
  querySurface,
  type FilterExpr,
  type GridApi,
  type GridWarningEvent,
} from "@bmesh/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BMesh } from "../components/bmesh";
import { stubViewportSize, type ViewportStub } from "./test-viewport";
import { useGridApi } from "./use-grid-api";
import { useUrlState } from "./use-url-state";

interface Row {
  id: string;
  name: string;
  amount: number;
}
const rows: Row[] = [
  { id: "1", name: "b", amount: 1 },
  { id: "2", name: "a", amount: 2 },
];
const getRowId = ({ id }: Row): string => id;
const makeAdapter = (multi = true) =>
  new InMemoryAdapter<Row>({
    rows,
    columns: [
      { id: "name", field: "name", type: "string" },
      { id: "amount", field: "amount", type: "number" },
    ],
    getRowId,
    capabilities: { sorting: { enabled: true, multi } },
  });
const openWith = (state: object): void => {
  const columns = { order: ["name", "amount"], widths: {}, hidden: [], pinned: {} };
  const text = btoa(JSON.stringify({ version: 3, columns, sort: [], ...state }));
  window.location.hash = `#grid=${text.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}`;
};
const scope: FilterExpr<Row> = {
  kind: "predicate",
  predicate: { field: "name", op: "eq", value: "a" },
};
const renderWithUrl = () => {
  const warnings: GridWarningEvent[] = [];
  const adapter = makeAdapter();
  const { result } = renderHook(() => {
    const api = useGridApi<Row>({
      adapter,
      getRowId,
      querySurface: querySurface<Row>({ filterSlots: { scope } }),
    });
    api.events.warning.subscribe((event) => warnings.push(event));
    useUrlState<Row>(api);
    return api;
  });
  return { api: result.current, warnings };
};

beforeEach(() => {
  window.location.hash = "";
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.location.hash = "";
});

describe("an entry of the URL", () => {
  it.each([{ kind: "and" }, { kind: "not" }, { kind: "predicate" }])(
    "INV-2 with the broken filter %j does not take the page down",
    (filter) => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      openWith({ filter });
      expect(renderWithUrl).not.toThrow();
    },
  );

  it("INV-5 that loses its filter keeps the slot `scope` of the app", () => {
    openWith({ filter: { kind: "predicate", predicate: { field: "ghost", op: "eq", value: 1 } } });
    const { api, warnings } = renderWithUrl();
    expect(warnings).toMatchObject([{ facet: "filter", columnId: "ghost" }]);
    expect(api.getFilterSlots()).toEqual({ scope });
    expect(api.getEffectiveFilter()).toEqual(scope);
  });
});

describe("INV-23 Shift-click where the adapter takes one sort", () => {
  let viewport: ViewportStub;
  beforeEach(() => {
    viewport = stubViewportSize(320, 800);
  });
  afterEach(() => viewport.restore());

  it("sorts by the clicked column", async () => {
    const api: GridApi<Row> = createGrid<Row>({ adapter: makeAdapter(false), getRowId });
    const { container } = render(<BMesh api={api} aria-label="Items" />);
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    act(() => void api.setSort([{ field: "name", direction: "asc" }]));
    const header = [...container.querySelectorAll('[role="columnheader"]')].find((element) =>
      element.textContent?.includes("amount"),
    )!;
    act(() => void fireEvent.click(header.querySelector("button") ?? header, { shiftKey: true }));
    expect(api.getState().sort).toEqual([{ field: "amount", direction: "asc" }]);
    api.destroy();
  });
});
