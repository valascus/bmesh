import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultInMemoryCapabilities } from "@hbfs-grid/core";
import type { GridApi, GridSnapshot, NormalizedColumn } from "@hbfs-grid/core";
import { HBFSGridProvider } from "../hooks/use-grid-api-context";
import type { HBFSGridSlots } from "../types/hbfs-grid-props";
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
  selection: { kind: "explicit", rowIds: new Set() },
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
      <HBFSGridProvider value={{ api, customRenderers: {} } as never}>
        <Header<Row> />
      </HBFSGridProvider>,
    );

    const headers = screen.getAllByRole("columnheader");
    expect(headers.map((header) => header.getAttribute("aria-colindex"))).toEqual(["1", "2", "3"]);
    expect(
      screen.getByText("amount").closest('[role="columnheader"]')?.getAttribute("aria-sort"),
    ).toBe("descending");
  });

  it("marks unsorted columns with aria-sort none", () => {
    render(
      <HBFSGridProvider value={{ api: makeApi([]), customRenderers: {} } as never}>
        <Header<Row> />
      </HBFSGridProvider>,
    );

    expect(
      screen.getByText("amount").closest('[role="columnheader"]')?.getAttribute("aria-sort"),
    ).toBe("none");
  });

  it("passes header slot context with a messages reader", () => {
    const slotApi = makeApi([]);
    const renderColumnHeaderControls: NonNullable<
      HBFSGridSlots<Row>["renderColumnHeaderControls"]
    > = (context) => (
      <button type="button">{context.messages("hbfs-grid.columnMenu.open", "Open menu")}</button>
    );

    render(
      <HBFSGridProvider value={{ api: slotApi, customRenderers: {} } as never}>
        <Header<Row> slots={{ renderColumnHeaderControls }} />
      </HBFSGridProvider>,
    );

    expect(screen.getAllByRole("button", { name: "Open menu" })).toHaveLength(3);
  });

  it("renders a filter control slot for filterable schema columns only", () => {
    const slotApi = makeApi([]);
    const renderColumnFilterControl: NonNullable<
      HBFSGridSlots<Row>["renderColumnFilterControl"]
    > = (context) => <button type="button">Filter {context.label}</button>;

    render(
      <HBFSGridProvider value={{ api: slotApi, customRenderers: {} } as never}>
        <Header<Row> slots={{ renderColumnFilterControl }} />
      </HBFSGridProvider>,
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
        <div role="grid" data-hbfs-grid-root="" data-testid="first-grid">
          <HBFSGridProvider value={{ api: firstApi, customRenderers: {} } as never}>
            <Header<Row> />
          </HBFSGridProvider>
          <div role="gridcell" data-hbfs-grid-column-id="amount" data-testid="first-cell" />
        </div>
        <div role="grid" data-hbfs-grid-root="" data-testid="second-grid">
          <HBFSGridProvider value={{ api: secondApi, customRenderers: {} } as never}>
            <Header<Row> />
          </HBFSGridProvider>
          <div role="gridcell" data-hbfs-grid-column-id="amount" data-testid="second-cell" />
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
        <HBFSGridProvider value={{ api: dragApi, customRenderers: {} } as never}>
          <Header<Row> />
        </HBFSGridProvider>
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
