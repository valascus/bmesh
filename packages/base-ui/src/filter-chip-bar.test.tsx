import { Sel } from "@bmesh/core";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdapterResult, GridApi, GridSnapshot, NormalizedColumn } from "@bmesh/core";
import type { GridToolbarContext } from "@bmesh/react";
import { DefaultFilterChipBar } from "./filter-chip-bar";

interface Row {
  amount: number;
  status: string;
  settledAt: string;
}

const amountColumn: NormalizedColumn<Row> = {
  kind: "schema",
  id: "amount",
  copyable: true,
  column: { id: "amount", field: "amount", type: "currency", currency: "USD" },
  overlay: { id: "amount", header: "Amount" },
};

const statusColumn: NormalizedColumn<Row> = {
  kind: "schema",
  id: "status",
  copyable: true,
  column: { id: "status", field: "status", type: "enum", values: ["open"] },
  overlay: { id: "status", enumLabels: { open: "Open" } },
};

const dateColumn: NormalizedColumn<Row> = {
  kind: "schema",
  id: "settledAt",
  copyable: true,
  column: { id: "settledAt", field: "settledAt", type: "date" },
  overlay: { id: "settledAt", header: "Settled" },
};

const makeSnapshot = (): GridSnapshot<Row> => ({
  queryState: { kind: "idle" },
  locale: "de-DE",
  rows: [],
  rowsStartIndex: 0,
  rowIdByIndex: [],
  pinnedTop: [],
  pinnedBottom: [],
  viewport: {
    scrollTop: 0,
    scrollLeft: 0,
    containerHeight: 200,
    containerWidth: 400,
    rowHeight: 32,
  },
  columnLayout: {
    visibleStart: [],
    visibleMain: [amountColumn, statusColumn, dateColumn],
    visibleEnd: [],
    hidden: [],
    widths: {},
    totalWidth: 360,
  },
  highlights: new Map(),
  columnFilters: {
    amount: { op: "between", value: [10, 20] },
    status: { op: "in", values: ["open"] },
    settledAt: { op: "eq", value: "2026-05-18" },
  },
  selection: Sel.fromIds([]),
});

afterEach(() => cleanup());

const makeContext = () => {
  const ok: AdapterResult<void> = { ok: true, value: undefined };
  const setColumnFilter = vi.fn(() => ok);
  const clearAllColumnFilters = vi.fn(() => ok);
  const snapshot = makeSnapshot();
  const context: GridToolbarContext<Row> = {
    api: { setColumnFilter } as unknown as GridApi<Row>,
    columnLayout: snapshot.columnLayout,
    formatContext: {
      locale: snapshot.locale ?? "en-US",
      messages: snapshot.messages ?? {},
      now: () => Date.now(),
    },
    messages: (_key, fallback) => fallback,
    columnFilters: snapshot.columnFilters,
    clearAllColumnFilters,
    selection: {
      selection: snapshot.selection,
      count: 0,
      precision: "exact",
      isAllMatching: false,
      resolving: false,
      clear: () => {},
    },
    bulkActions: [],
    runBulkAction: () => {},
    resolveBulkAction: () => ({ visible: true, disabled: false }),
    isBulkActionPending: () => false,
  };
  return { context, setColumnFilter, clearAllColumnFilters };
};

describe("DefaultFilterChipBar", () => {
  it("renders chip labels for currency, date, and enum filters", () => {
    const { context } = makeContext();
    const amountStart = new Intl.NumberFormat("de-DE", {
      style: "currency",
      currency: "USD",
    }).format(10);
    const amountEnd = new Intl.NumberFormat("de-DE", {
      style: "currency",
      currency: "USD",
    }).format(20);
    const settledDate = new Intl.DateTimeFormat("de-DE").format(new Date(2026, 4, 18));

    render(<DefaultFilterChipBar context={context} />);

    expect(
      screen.getByText((_, element) => {
        return element?.textContent === `Amount Between ${amountStart} - ${amountEnd}`;
      }),
    ).toBeTruthy();
    expect(screen.getByText("status In Open")).toBeTruthy();
    expect(screen.getByText(`Settled Equals ${settledDate}`)).toBeTruthy();
  });

  it("removes one chip through setColumnFilter", () => {
    const { context, setColumnFilter } = makeContext();

    render(<DefaultFilterChipBar context={context} />);
    screen.getAllByRole("button", { name: "Remove filter" })[0]?.click();

    expect(setColumnFilter).toHaveBeenCalledWith("amount", null);
  });

  it("clears all column filters", () => {
    const { context, clearAllColumnFilters } = makeContext();

    render(<DefaultFilterChipBar context={context} />);
    screen.getByRole("button", { name: "Clear all filters" }).click();

    expect(clearAllColumnFilters).toHaveBeenCalled();
  });

  it("renders chips for hidden filtered columns", () => {
    const { context } = makeContext();
    context.columnLayout = {
      ...context.columnLayout,
      visibleMain: [amountColumn, dateColumn],
      hidden: [statusColumn],
    };

    render(<DefaultFilterChipBar context={context} />);

    expect(screen.getByText("status In Open")).toBeTruthy();
  });
});
