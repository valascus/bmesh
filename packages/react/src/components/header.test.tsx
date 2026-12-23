import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Sel, defaultInMemoryCapabilities } from "@bmesh/core";
import type { GridApi, GridSnapshot, NormalizedColumn } from "@bmesh/core";
import { BMeshProvider } from "../hooks/use-grid-api-context";
import type { BMeshSlots } from "../types/bmesh-props";
import { Header } from "./header";

interface Row {
  id: string;
  amount: number;
  status: string;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const schemaColumn = (id: keyof Row): NormalizedColumn<Row> => ({
  kind: "schema",
  id,
  copyable: true,
  column: { id, field: id, type: id === "amount" ? "number" : "string" },
});

const snapshot: GridSnapshot<Row> = {
  queryState: { kind: "success", viewQueryKey: "v", fetchedAt: 1 },
  rows: [],
  rowsStartIndex: 0,
  rowIdByIndex: [],
  pinnedTop: [],
  pinnedBottom: [],
  totalCount: 0,
  viewport: {
    scrollTop: 0,
    scrollLeft: 0,
    containerHeight: 200,
    containerWidth: 600,
    rowHeight: 32,
  },
  columnLayout: {
    visibleStart: [schemaColumn("id")],
    visibleMain: [schemaColumn("amount")],
    visibleEnd: [schemaColumn("status")],
    hidden: [],
    widths: { id: 80, amount: 120, status: 120 },
    totalWidth: 320,
  },
  highlights: new Map(),
  selection: Sel.fromIds([]),
};

const makeApi = (
  sort: readonly { field: keyof Row; direction: "asc" | "desc" }[],
  nextSnapshot: GridSnapshot<Row> = snapshot,
) =>
  ({
    subscribe: () => () => {},
    getSnapshot: () => nextSnapshot,
    getCapabilities: () => defaultInMemoryCapabilities(),
    getState: () =>
      ({
        version: 3,
        columns: { order: [], widths: {}, hidden: [], pinned: {} },
        sort,
        expandedGroups: [],
        expandedDetail: [],
        selection: { kind: "explicit", rowIds: [] },
      }) as never,
    getEffectiveFilterOperators: vi.fn((columnId: string) =>
      columnId === "amount" ? ["eq", "gt"] : [],
    ),
    _sortField: (columnId: string) => columnId,
    getNormalizedColumns: () => nextSnapshot.columnLayout.visibleMain,
    setColumnFilter: vi.fn(() => ({ ok: true, value: undefined })),
    setSort: vi.fn(() => ({ ok: true, value: undefined })),
    setColumnOrder: vi.fn(() => ({ ok: true, value: undefined })),
    setColumnPinning: () => ({ ok: true, value: undefined }),
    setColumnVisibility: () => ({ ok: true, value: undefined }),
    setColumnWidth: vi.fn(() => ({ ok: true, value: undefined })),
    focusCell: () => ({ ok: true, value: undefined }),
  }) as unknown as GridApi<Row>;

const api = makeApi([{ field: "amount", direction: "desc" }]);

describe("<Header>", () => {
  it("uses the shared aria-colindex calculation across pinned and main panes", () => {
    render(
      <BMeshProvider value={{ api, customRenderers: {} } as never}>
        <Header<Row> />
      </BMeshProvider>,
    );

    const headers = screen.getAllByRole("columnheader");
    expect(headers.map((header) => header.getAttribute("aria-colindex"))).toEqual(["1", "2", "3"]);
    expect(
      screen.getByText("amount").closest('[role="columnheader"]')?.getAttribute("aria-sort"),
    ).toBe("descending");
  });

  it("marks unsorted columns with aria-sort none", () => {
    render(
      <BMeshProvider value={{ api: makeApi([]), customRenderers: {} } as never}>
        <Header<Row> />
      </BMeshProvider>,
    );

    expect(
      screen.getByText("amount").closest('[role="columnheader"]')?.getAttribute("aria-sort"),
    ).toBe("none");
  });

  it("numbers the sorted columns only when there are several (R-PRO-34)", () => {
    const show = (sort: Parameters<typeof makeApi>[0]) =>
      render(
        <BMeshProvider value={{ api: makeApi(sort), customRenderers: {} } as never}>
          <Header<Row> />
        </BMeshProvider>,
      );
    show([{ field: "amount", direction: "desc" }]);
    expect(screen.queryByLabelText(/^Sort priority/)).toBeNull();
    cleanup();
    show([
      { field: "amount", direction: "desc" },
      { field: "status", direction: "asc" },
    ]);
    expect(screen.getByLabelText("Sort priority 1")).toBeTruthy();
    expect(screen.getByLabelText("Sort priority 2")).toBeTruthy();
    // Two grids of a page show the same columns: an id would be there twice.
    expect(document.querySelector("[id^=bmesh-sort], [aria-describedby]")).toBeNull();
  });

  it("a direction chosen in the menu sorts by that column alone (master plan §8.1.3)", () => {
    const sorted = makeApi([
      { field: "status", direction: "asc" },
      { field: "amount", direction: "asc" },
    ]);
    render(
      <BMeshProvider value={{ api: sorted, customRenderers: {} } as never}>
        <Header<Row>
          slots={{
            renderColumnHeaderControls: ({ label, actions }) => (
              <button type="button" onClick={() => actions.setSort("desc")}>
                {`${label} down`}
              </button>
            ),
          }}
        />
      </BMeshProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "amount down" }));
    expect(sorted.setSort).toHaveBeenCalledWith([{ field: "amount", direction: "desc" }]);
  });

  it("passes header slot context with a messages reader", () => {
    const slotApi = makeApi([]);
    const renderColumnHeaderControls: NonNullable<BMeshSlots<Row>["renderColumnHeaderControls"]> = (
      context,
    ) => <button type="button">{context.messages("bmesh.columnMenu.open", "Open menu")}</button>;

    render(
      <BMeshProvider value={{ api: slotApi, customRenderers: {} } as never}>
        <Header<Row> slots={{ renderColumnHeaderControls }} />
      </BMeshProvider>,
    );

    expect(screen.getAllByRole("button", { name: "Open menu" })).toHaveLength(3);
  });

  it("renders a filter control slot for filterable schema columns only", () => {
    const slotApi = makeApi([]);
    const renderColumnFilterControl: NonNullable<BMeshSlots<Row>["renderColumnFilterControl"]> = (
      context,
    ) => <button type="button">Filter {context.label}</button>;

    render(
      <BMeshProvider value={{ api: slotApi, customRenderers: {} } as never}>
        <Header<Row> slots={{ renderColumnFilterControl }} />
      </BMeshProvider>,
    );

    expect(screen.getByRole("button", { name: "Filter amount" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Filter id" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Filter status" })).toBeNull();
  });

  it("scopes autosize measurements to the containing grid", () => {
    const firstApi = makeApi([]);
    const secondApi = makeApi([]);
    render(
      <>
        <div role="grid" data-bmesh-root="" data-testid="first-grid">
          <BMeshProvider value={{ api: firstApi, customRenderers: {} } as never}>
            <Header<Row> />
          </BMeshProvider>
          <div role="gridcell" data-bmesh-column-id="amount" data-testid="first-cell" />
        </div>
        <div role="grid" data-bmesh-root="" data-testid="second-grid">
          <BMeshProvider value={{ api: secondApi, customRenderers: {} } as never}>
            <Header<Row> />
          </BMeshProvider>
          <div role="gridcell" data-bmesh-column-id="amount" data-testid="second-cell" />
        </div>
      </>,
    );
    const firstGrid = screen.getByTestId("first-grid");
    const label = within(firstGrid).getByText("amount");
    const resizeHandle = within(firstGrid).getByRole("separator", { name: "Resize amount" });
    const firstCell = screen.getByTestId("first-cell");
    const secondCell = screen.getByTestId("second-cell");
    const setMeasuredWidth = (element: Element, width: number) => {
      Object.defineProperty(element, "scrollWidth", { configurable: true, value: width });
      vi.spyOn(element, "getBoundingClientRect").mockReturnValue({
        x: 0,
        y: 0,
        width,
        height: 24,
        top: 0,
        right: width,
        bottom: 24,
        left: 0,
        toJSON: () => ({}),
      });
    };
    setMeasuredWidth(label, 80);
    setMeasuredWidth(firstCell, 160);
    setMeasuredWidth(secondCell, 500);

    fireEvent.doubleClick(resizeHandle);

    expect(firstApi.setColumnWidth).toHaveBeenCalledWith("amount", 160);
    expect(firstApi.setColumnWidth).not.toHaveBeenCalledWith("amount", 500);
    expect(secondApi.setColumnWidth).not.toHaveBeenCalled();
  });

  it("T-I18N-01 says a refused drop in the words of the grid, and nothing for a press", () => {
    const words = "Hier nicht möglich";
    const dragApi = makeApi([], {
      ...snapshot,
      messages: { "bmesh.header.dropRefused": words },
    });
    const onAnnounce = vi.fn();
    render(
      <BMeshProvider value={{ api: dragApi, customRenderers: {} } as never}>
        <Header<Row> onAnnounce={onAnnounce} />
      </BMeshProvider>,
    );
    const header = screen.getByText("amount").closest('[role="columnheader"]')!;
    fireEvent.pointerDown(header, { clientX: 140, pointerId: 1 });
    fireEvent.pointerUp(window, { clientX: 141, pointerId: 1 });
    expect(onAnnounce).not.toHaveBeenCalled();
    fireEvent.pointerDown(header, { clientX: 140, pointerId: 1 });
    fireEvent.pointerUp(window, { clientX: 9000, pointerId: 1 });
    expect(onAnnounce.mock.calls).toEqual([[words]]);
    expect(dragApi.setColumnOrder).not.toHaveBeenCalled();
  });

  it("suppresses the trailing sort click after a drag even when the click is delayed", () => {
    vi.useFakeTimers();
    const dragSnapshot: GridSnapshot<Row> = {
      ...snapshot,
      columnLayout: {
        ...snapshot.columnLayout,
        visibleStart: [],
        visibleMain: [schemaColumn("id"), schemaColumn("amount"), schemaColumn("status")],
        visibleEnd: [],
        widths: { id: 80, amount: 120, status: 120 },
        totalWidth: 320,
      },
    };
    const dragApi = makeApi([], dragSnapshot);
    render(
      <div role="grid">
        <BMeshProvider value={{ api: dragApi, customRenderers: {} } as never}>
          <Header<Row> />
        </BMeshProvider>
      </div>,
    );
    const amountHeader = screen.getByText("amount").closest('[role="columnheader"]');
    const statusHeader = screen.getByText("status").closest('[role="columnheader"]');
    if (!amountHeader || !statusHeader) throw new Error("column headers not found");
    vi.spyOn(amountHeader, "getBoundingClientRect").mockReturnValue({
      x: 80,
      y: 0,
      width: 120,
      height: 24,
      top: 0,
      right: 200,
      bottom: 24,
      left: 80,
      toJSON: () => ({}),
    });
    vi.spyOn(statusHeader, "getBoundingClientRect").mockReturnValue({
      x: 200,
      y: 0,
      width: 120,
      height: 24,
      top: 0,
      right: 320,
      bottom: 24,
      left: 200,
      toJSON: () => ({}),
    });

    fireEvent.pointerDown(amountHeader, { clientX: 140, pointerId: 1 });
    fireEvent.pointerMove(window, { clientX: 260, pointerId: 1 });
    fireEvent.pointerUp(window, { clientX: 260, pointerId: 1 });
    vi.runOnlyPendingTimers();
    fireEvent.click(amountHeader);

    expect(dragApi.setColumnOrder).toHaveBeenCalled();
    expect(dragApi.setSort).not.toHaveBeenCalled();
  });
});
