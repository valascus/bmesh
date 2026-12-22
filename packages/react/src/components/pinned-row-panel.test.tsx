// @vitest-environment happy-dom
import { Sel } from "@bmesh/core";
import { cleanup, render, screen } from "@testing-library/react";
import { createScrollXController, ScrollXProvider } from "./horizontal-window";
import { afterEach, describe, expect, it } from "vitest";
import type { GridSnapshot, NormalizedColumn } from "@bmesh/core";
import { PinnedRowPanel } from "./pinned-row-panel";

afterEach(() => cleanup());

interface Row {
  id: string;
  amount?: number;
  status?: string;
}

const column: NormalizedColumn<Row> = {
  kind: "schema",
  id: "id",
  copyable: true,
  column: { id: "id", field: "id", type: "string" },
};

const amountColumn: NormalizedColumn<Row> = {
  kind: "schema",
  id: "amount",
  copyable: true,
  column: { id: "amount", field: "amount", type: "number" },
};

const statusColumn: NormalizedColumn<Row> = {
  kind: "schema",
  id: "status",
  copyable: true,
  column: { id: "status", field: "status", type: "string" },
};

const snapshot: GridSnapshot<Row> = {
  queryState: { kind: "success", viewQueryKey: "v", fetchedAt: 1 },
  rows: [],
  rowsStartIndex: 0,
  rowIdByIndex: [],
  pinnedTop: [{ id: "top" }],
  pinnedBottom: [{ id: "bottom" }],
  totalCount: 10,
  viewport: {
    scrollTop: 0,
    scrollLeft: 0,
    containerHeight: 32,
    containerWidth: 120,
    rowHeight: 32,
  },
  columnLayout: {
    visibleStart: [],
    visibleMain: [column],
    visibleEnd: [],
    hidden: [],
    widths: { id: 120 },
    totalWidth: 120,
  },
  highlights: new Map(),
  selection: Sel.fromIds([]),
};

describe("<PinnedRowPanel>", () => {
  it("counts aria-colindex from 1 over the pinned panes and the scrolled main pane", () => {
    const columnOf = (id: string): NormalizedColumn<Row> => ({
      kind: "schema",
      id,
      copyable: true,
      column: { id, type: "string" } as never,
    });
    const main = Array.from({ length: 10 }, (_, index) => `m${index}`);
    const ids = ["s0", "s1", ...main, "e0"];
    render(
      <PinnedRowPanel
        position="top"
        rows={snapshot.pinnedTop}
        view={{
          ...snapshot,
          viewport: { ...snapshot.viewport, scrollLeft: 500, containerWidth: 200 },
          columnLayout: {
            visibleStart: ["s0", "s1"].map(columnOf),
            visibleMain: main.map(columnOf),
            visibleEnd: [columnOf("e0")],
            hidden: [],
            widths: Object.fromEntries(ids.map((id) => [id, 100])),
            totalWidth: ids.length * 100,
          },
        }}
        getRowId={(row) => row.id}
        renderCell={(_, columnId) => columnId}
        prefetchColumns={1}
      />,
    );
    const shown = screen
      .getAllByRole("gridcell")
      .map((cell) => [cell.textContent, Number(cell.getAttribute("aria-colindex"))]);
    expect(shown).toEqual([
      ["s0", 1],
      ["s1", 2],
      ["m4", 7],
      ["m5", 8],
      ["m6", 9],
      ["m7", 10],
      ["e0", 13],
    ]);
  });

  it("renders pinned rows with stable panel selectors", () => {
    render(
      <PinnedRowPanel
        position="top"
        rows={snapshot.pinnedTop}
        view={snapshot}
        getRowId={(row) => row.id}
        renderCell={(row) => row.id}
      />,
    );

    expect(screen.getByRole("rowgroup").getAttribute("data-bmesh-pinned-position")).toBe("top");
    expect(screen.getByRole("row").getAttribute("data-bmesh-pinned-row-id")).toBe("top");
    expect(document.querySelector('[data-bmesh-row-id="top"]')).toBeNull();
    expect(screen.getByText("top")).toBeTruthy();
  });

  it("indexes bottom pinned rows after the logical body rows", () => {
    render(
      <PinnedRowPanel
        position="bottom"
        rows={snapshot.pinnedBottom}
        view={snapshot}
        getRowId={(row) => row.id}
        renderCell={(row) => row.id}
      />,
    );

    expect(screen.getByRole("row").getAttribute("aria-rowindex")).toBe("13");
  });

  it("renders pinned rows with pinned panes, column widths, and scroll offset", () => {
    const nextSnapshot: GridSnapshot<Row> = {
      ...snapshot,
      pinnedTop: [{ id: "top", amount: 42, status: "open" }],
      viewport: { ...snapshot.viewport, scrollLeft: 16 },
      columnLayout: {
        visibleStart: [column],
        visibleMain: [amountColumn],
        visibleEnd: [statusColumn],
        hidden: [],
        widths: { id: 80, amount: 120, status: 90 },
        totalWidth: 290,
      },
    };

    const scrollX = createScrollXController();
    scrollX.set(16);
    render(
      <ScrollXProvider value={scrollX}>
        <PinnedRowPanel
          position="top"
          rows={nextSnapshot.pinnedTop}
          view={nextSnapshot}
          getRowId={(row) => row.id}
        />
      </ScrollXProvider>,
    );

    expect(document.querySelector('[data-pinned-pane="start"]')).toBeTruthy();
    expect(document.querySelector('[data-pinned-pane="end"]')).toBeTruthy();
    // One --bmesh-scroll-x write on the panel (pane container); strips carry no transform.
    expect(
      document
        .querySelector<HTMLElement>(".bmesh-pinned-panel")
        ?.style.getPropertyValue("--bmesh-scroll-x"),
    ).toBe("-16px");
    const strip = document.querySelector<HTMLElement>(".bmesh-pinned-row-main .bmesh-row-inner");
    expect(strip?.classList.contains("bmesh-row-strip")).toBe(true);
    expect(strip?.style.transform).toBe("");
    expect(
      document.querySelector<HTMLElement>('[data-bmesh-column-id="amount"]')?.style.width,
    ).toBe("120px");
  });

  it("uses the provided horizontal prefetch window", () => {
    const columns = Array.from(
      { length: 5 },
      (_, index): NormalizedColumn<Row> => ({
        kind: "schema",
        id: `c${index}`,
        copyable: true,
        column: { id: `c${index}`, field: "id", type: "string" },
      }),
    );
    const nextSnapshot: GridSnapshot<Row> = {
      ...snapshot,
      pinnedTop: [{ id: "top" }],
      viewport: { ...snapshot.viewport, containerWidth: 50, scrollLeft: 100 },
      columnLayout: {
        visibleStart: [],
        visibleMain: columns,
        visibleEnd: [],
        hidden: [],
        widths: Object.fromEntries(columns.map((column) => [column.id, 50])),
        totalWidth: 250,
      },
    };

    render(
      <PinnedRowPanel
        position="top"
        rows={nextSnapshot.pinnedTop}
        view={nextSnapshot}
        getRowId={(row) => row.id}
        renderCell={(_row, columnId) => columnId}
        prefetchColumns={0}
      />,
    );

    expect(screen.queryByText("c0")).toBeNull();
    expect(screen.getByText("c2")).toBeTruthy();
    expect(screen.queryByText("c4")).toBeNull();
  });

  it("wraps pinned rows in a positioner host and composes row tone classes", () => {
    const withFormat: GridSnapshot<Row> = {
      ...snapshot,
      rowFormat: {
        rowClassName: "bmesh-row-tone-neutral",
        rowClassRules: { "bmesh-row-tone-danger": (r: Row) => (r.amount ?? 0) < 0 },
      },
    };
    render(
      <PinnedRowPanel
        position="top"
        rows={[{ id: "p1", amount: -5 }]}
        view={withFormat}
        getRowId={(r) => r.id}
      />,
    );
    const host = document.querySelector(".bmesh-pinned-row-positioner") as HTMLElement;
    expect(host).not.toBeNull();
    expect(host.style.height).toBe("32px");
    const row = document.querySelector(".bmesh-pinned-row") as HTMLElement;
    expect(row.classList.contains("bmesh-row-tone-danger")).toBe(true);
  });

  it("composes cell tone classes and inline styles on pinned cells", () => {
    const amountWithFormat = {
      ...amountColumn,
      overlay: {
        cellClassRules: { "bmesh-cell-tone-danger": (value: unknown) => (value as number) < 0 },
        cellStyle: (value: unknown) => ((value as number) < 0 ? { fontWeight: 700 } : {}),
      },
    } as never as NormalizedColumn<Row>;
    const withCols: GridSnapshot<Row> = {
      ...snapshot,
      columnLayout: {
        ...snapshot.columnLayout,
        visibleMain: [amountWithFormat],
        widths: { amount: 120 },
      },
    };
    render(
      <PinnedRowPanel
        position="top"
        rows={[{ id: "p1", amount: -5 }]}
        view={withCols}
        getRowId={(r) => r.id}
      />,
    );
    const cell = document.querySelector(".bmesh-pinned-row .bmesh-cell") as HTMLElement;
    expect(cell.classList.contains("bmesh-cell-tone-danger")).toBe(true);
    expect(cell.style.fontWeight).toBe("700");
  });

  it("renders a plain pinned cell with no tone class when the column has no format config", () => {
    render(
      <PinnedRowPanel
        position="top"
        rows={[{ id: "p1", amount: -5 }]}
        view={{
          ...snapshot,
          columnLayout: {
            ...snapshot.columnLayout,
            visibleMain: [statusColumn],
            widths: { status: 120 },
          },
        }}
        getRowId={(r) => r.id}
      />,
    );
    const cell = document.querySelector(".bmesh-pinned-row .bmesh-cell") as HTMLElement;
    expect(cell.className).toBe("bmesh-cell");
  });
});
