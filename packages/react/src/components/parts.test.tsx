// @vitest-environment happy-dom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createGrid, geometryOf, InMemoryAdapter, type GridApi } from "@bmesh/core";
import { initGridOptions, rowCheckboxPart } from "../hooks/grid-options";
import {
  makeCountingAdapter,
  settleReal,
  testGetRowId,
  type TestRow,
} from "../hooks/test-adapters";
import { useGridLayout } from "../hooks/use-grid-layout";
import { usePortalContainer } from "../hooks/use-grid-options";
import { BMesh } from "./bmesh";
import { BMeshParts } from "./parts";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const runningGrid = async (rows: TestRow[] | undefined = undefined): Promise<GridApi<TestRow>> => {
  const adapter =
    rows === undefined
      ? makeCountingAdapter().adapter
      : new InMemoryAdapter<TestRow>({
          rows,
          columns: [{ id: "amount", field: "amount", type: "number" }],
          getRowId: testGetRowId,
        });
  const api = createGrid<TestRow>({ adapter, getRowId: testGetRowId, enabled: false });
  return api;
};

const startAndSettle = async (api: GridApi<TestRow>) => {
  await act(async () => {
    api.start();
    await settleReal();
  });
};

/** Every DOM child of the Grid element is a row or rowgroup (T-A11Y-08 unit part). */
const gridChildRoles = (container: HTMLElement): string[] => {
  const grid = container.querySelector('[data-bmesh-part="grid"]');
  return Array.from(grid?.children ?? []).map((child) => child.getAttribute("role") ?? "none");
};

const Composed = ({ api }: { api: GridApi<TestRow> }) => (
  <BMeshParts.Root api={api}>
    <div role="toolbar" aria-label="Tools">
      <button type="button">Add</button>
    </div>
    <BMeshParts.Grid aria-label="Items">
      <BMeshParts.Header />
      <BMeshParts.Body />
      <BMeshParts.Footer mode="count" />
    </BMeshParts.Grid>
    <BMeshParts.Overlay reserve={{ bottom: true }}>bulk bar</BMeshParts.Overlay>
  </BMeshParts.Root>
);

describe("P2 composition parts (§7.8)", () => {
  it("T-CP-01 parts compose: Root has no role, Grid owns role and name, chrome sits outside Grid", async () => {
    const api = await runningGrid();
    const { container } = render(<Composed api={api} />);
    await startAndSettle(api);
    const root = container.querySelector<HTMLElement>('[data-bmesh-part="root"]')!;
    expect(root.getAttribute("role")).toBeNull();
    const grids = container.querySelectorAll('[role="grid"], [role="treegrid"]');
    expect(grids).toHaveLength(1);
    const grid = grids[0]!;
    expect(grid.getAttribute("aria-label")).toBe("Items");
    expect(grid.getAttribute("aria-colcount")).toBe("1");
    expect(grid.getAttribute("aria-rowcount")).not.toBeNull();
    expect(grid.querySelector('[role="toolbar"]')).toBeNull();
    expect(root.querySelector('[role="toolbar"]')).not.toBeNull();
    expect(grid.querySelector('[data-bmesh-part="overlay"]')).toBeNull();
    expect(grid.querySelector(".bmesh-footer")?.textContent).toBe("50 rows");
    expect(gridChildRoles(container).every((role) => role === "row" || role === "rowgroup")).toBe(
      true,
    );
    api.destroy();
  });

  it("T-CP-02 one-piece <BMesh> renders the same structure as the parts", async () => {
    const a = await runningGrid();
    const b = await runningGrid();
    const parts = render(<Composed api={a} />);
    const onePiece = render(
      <BMesh
        api={b}
        aria-label="Items"
        toolbar={
          <div role="toolbar" aria-label="Tools">
            <button type="button">Add</button>
          </div>
        }
        footer="count"
        overlay="bulk bar"
      />,
    );
    await startAndSettle(a);
    await startAndSettle(b);
    const shape = (container: HTMLElement) => {
      const root = container.querySelector('[data-bmesh-part="root"]')!;
      return {
        rootChildren: Array.from(root.children).map(
          (child) => child.getAttribute("data-bmesh-part") ?? child.getAttribute("role"),
        ),
        gridChildren: gridChildRoles(container),
        rows: container.querySelectorAll('[role="row"]').length,
      };
    };
    expect(shape(onePiece.container)).toEqual(shape(parts.container));
    a.destroy();
    b.destroy();
  });

  it("T-CP-03 the Body (viewport rowgroup) stays mounted through loading, success and empty", async () => {
    const api = await runningGrid([]);
    const { container } = render(<Composed api={api} />);
    const viewport = container.querySelector(".bmesh-viewport");
    expect(viewport).not.toBeNull();
    await startAndSettle(api);
    expect(container.querySelector(".bmesh-viewport")).toBe(viewport);
    api.destroy();
  });

  it("T-ST-06 body mounted in empty state; the state renders in row > gridcell with aria-colspan", async () => {
    const api = await runningGrid([]);
    const { container } = render(<Composed api={api} />);
    await startAndSettle(api);
    const stateRow = container.querySelector('[data-bmesh-state="empty"]');
    expect(stateRow?.getAttribute("role")).toBe("row");
    const cell = stateRow?.querySelector('[role="gridcell"]');
    expect(cell?.getAttribute("aria-colspan")).toBe("1");
    expect(cell?.querySelector('[role="status"]')).not.toBeNull();
    expect(container.querySelector(".bmesh-viewport")).not.toBeNull();
    api.destroy();
  });

  it("T-A11Y-08 Grid has only row/rowgroup children in loading, empty, error and data states", async () => {
    const check = (container: HTMLElement) =>
      expect(
        gridChildRoles(container).filter((role) => role !== "row" && role !== "rowgroup"),
      ).toEqual([]);
    // Loading: the skeleton row is aria-hidden.
    const loading = createGrid<TestRow>({
      adapter: makeCountingAdapter({ hang: true }).adapter,
      getRowId: testGetRowId,
      enabled: false,
    });
    const first = render(<Composed api={loading} />);
    await startAndSettle(loading);
    check(first.container);
    expect(
      first.container.querySelector('[data-bmesh-state="loading"]')?.getAttribute("aria-hidden"),
    ).toBe("true");
    loading.destroy();
    cleanup();
    // Empty.
    const empty = await runningGrid([]);
    const second = render(<Composed api={empty} />);
    await startAndSettle(empty);
    check(second.container);
    empty.destroy();
    cleanup();
    // Error.
    const failing = createGrid<TestRow>({
      adapter: {
        ...makeCountingAdapter().adapter,
        getRows: async () => ({ ok: false, error: { kind: "network", message: "down" } }),
      },
      getRowId: testGetRowId,
      enabled: false,
    });
    const third = render(<Composed api={failing} />);
    await startAndSettle(failing);
    check(third.container);
    expect(
      third.container.querySelector('[data-bmesh-state="error"] [role="alert"]'),
    ).not.toBeNull();
    failing.destroy();
    cleanup();
    // Data.
    const data = await runningGrid();
    const fourth = render(<Composed api={data} />);
    await startAndSettle(data);
    check(fourth.container);
    data.destroy();
  });

  it("missing accessible name is a dev error (R-NFR-02)", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const api = await runningGrid();
    render(
      <BMeshParts.Root api={api}>
        <BMeshParts.Grid>
          <BMeshParts.Body />
        </BMeshParts.Grid>
      </BMeshParts.Root>,
    );
    expect(error.mock.calls.some(([m]) => String(m).includes("missing-accessible-name"))).toBe(
      true,
    );
    api.destroy();
  });

  it("T-CP-04 useGridLayout follows onLayout from the attached DOM provider", async () => {
    const api = await runningGrid();
    const widths: number[] = [];
    const Probe = () => {
      widths.push(useGridLayout((layout) => layout.pinnedStartWidth + layout.rowHeight));
      return null;
    };
    render(
      <BMeshParts.Root api={api}>
        <Probe />
        <BMeshParts.Grid aria-label="Items">
          <BMeshParts.Header />
          <BMeshParts.Body />
        </BMeshParts.Grid>
      </BMeshParts.Root>,
    );
    await startAndSettle(api);
    const host = geometryOf(api);
    expect(host.getRowElement("0")).not.toBeNull();
    expect(host.getCellElement("0", "amount")).not.toBeNull();
    expect(host.getRowElement("missing")).toBeNull();
    expect(widths.at(-1)).toBe(host.getLayout().rowHeight);
    api.destroy();
  });

  it("T-CP-46 the first layout is read in the frame after the mount, and not in its commit", async () => {
    const api = await runningGrid();
    const host = geometryOf(api);
    const read = vi.spyOn(host, "notifyLayout");
    const heights: number[] = [];
    const Probe = () => {
      heights.push(useGridLayout((layout) => layout.rowHeight));
      return null;
    };
    render(
      <BMeshParts.Root api={api}>
        <Probe />
        <BMeshParts.Grid aria-label="Items">
          <BMeshParts.Body />
        </BMeshParts.Grid>
      </BMeshParts.Root>,
    );
    expect(read).not.toHaveBeenCalled();
    await act(() => new Promise<void>((done) => requestAnimationFrame(() => done())));
    expect(read).toHaveBeenCalled();
    expect(heights.at(-1)).toBe(host.getLayout().rowHeight);
    api.destroy();
  });

  it("T-CP-05 a floating '+' is positioned from getColumnRect / getLayout (unit)", async () => {
    const api = await runningGrid();
    render(<Composed api={api} />);
    await startAndSettle(api);
    const host = geometryOf(api);
    const rect = host.getColumnRect("amount");
    expect(rect).toBeDefined();
    // The "+" sits right after the last column, inside the body.
    const plusX = rect!.x + rect!.width;
    expect(plusX).toBe(host.getLayout().body.x + host.getLayout().pinnedStartWidth + rect!.width);
    api.destroy();
  });

  it("T-CP-06 Overlay reserve feeds scroll padding on the Body so the focused cell stays visible", async () => {
    const api = await runningGrid();
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        const height = this.classList.contains("bmesh-overlay-part") ? 80 : 0;
        return {
          x: 0,
          y: 0,
          top: 0,
          left: 0,
          right: 300,
          bottom: height,
          width: 300,
          height,
        } as DOMRect;
      },
    );
    const { container, rerender } = render(<Composed api={api} />);
    const viewport = container.querySelector<HTMLElement>(".bmesh-viewport")!;
    expect(viewport.style.scrollPaddingBottom).toBe("80px");
    rerender(
      <BMeshParts.Root api={api}>
        <BMeshParts.Grid aria-label="Items">
          <BMeshParts.Body />
        </BMeshParts.Grid>
      </BMeshParts.Root>,
    );
    expect(container.querySelector<HTMLElement>(".bmesh-viewport")!.style.scrollPaddingBottom).toBe(
      "",
    );
    api.destroy();
  });

  it("T-CP-07 portalContainer reaches header slot contexts and usePortalContainer", async () => {
    const api = await runningGrid();
    const portal = document.createElement("div");
    const channel = initGridOptions(api, { portalContainer: portal });
    const seen: unknown[] = [];
    const Probe = () => {
      seen.push(usePortalContainer(api));
      return null;
    };
    render(
      <BMeshParts.Root api={api}>
        <Probe />
        <BMeshParts.Grid aria-label="Items">
          <BMeshParts.Header
            renderColumnHeaderControls={(ctx) => {
              seen.push(ctx.portalContainer);
              return null;
            }}
          />
          <BMeshParts.Body />
        </BMeshParts.Grid>
      </BMeshParts.Root>,
    );
    expect(seen.length).toBeGreaterThan(1);
    expect(seen.every((value) => value === portal)).toBe(true);
    const next = document.createElement("section");
    act(() => channel.setLatest({ portalContainer: next }));
    expect(seen.at(-1)).toBe(next);
    api.destroy();
  });

  it("T-CP-08 getTestId produces ${grid}-select-all and ${grid}-row-${index}-checkbox", async () => {
    const api = await runningGrid();
    const channel = initGridOptions(api, { getTestId: (part) => `orders-${part}` });
    const { container } = render(<Composed api={api} />);
    await startAndSettle(api); // there is no count, so no footer, before that
    expect(channel.testId("select-all")).toBe("orders-select-all");
    expect(channel.testId(rowCheckboxPart(12))).toBe("orders-row-12-checkbox");
    expect(container.querySelector('[data-testid="orders-grid"]')?.getAttribute("role")).toBe(
      "grid",
    );
    expect(container.querySelector('[data-testid="orders-root"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="orders-footer"]')).not.toBeNull();
    api.destroy();
  });

  it("T-CP-11 renderBanner renders a sticky one-cell banner row before the data rows", async () => {
    const api = await runningGrid();
    const { container } = render(
      <BMeshParts.Root api={api}>
        <BMeshParts.Grid aria-label="Items">
          <BMeshParts.Header />
          <BMeshParts.Body renderBanner={({ live }) => <span>stale: {live.pendingCount}</span>} />
        </BMeshParts.Grid>
      </BMeshParts.Root>,
    );
    await startAndSettle(api);
    const banner = container.querySelector<HTMLElement>(".bmesh-banner-row");
    expect(banner?.getAttribute("role")).toBe("row");
    expect(banner?.querySelector('[role="gridcell"]')?.textContent).toBe("stale: 0");
    const children = gridChildRoles(container);
    expect(children.every((role) => role === "row" || role === "rowgroup")).toBe(true);
    // Header first, banner second, rows after.
    const grid = container.querySelector('[data-bmesh-part="grid"]')!;
    expect(grid.children[1]).toBe(banner);
    api.destroy();
  });
});
