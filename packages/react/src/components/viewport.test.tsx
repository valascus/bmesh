// @vitest-environment happy-dom
import { Sel } from "@bmesh/core";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GridApi, GridSnapshot } from "@bmesh/core";
import { BMeshProvider } from "../hooks/use-grid-api-context";
import type { GridInteractionHandlers } from "../interactions/use-grid-interactions";
import { RowElementMapProvider } from "../intent/row-element-map";
import { Viewport } from "./viewport";

const NO_IDS: readonly string[] = [];

interface Row {
  id: string;
}

afterEach(() => cleanup());

const snapshot: GridSnapshot<Row> = {
  queryState: { kind: "success", viewQueryKey: "v", fetchedAt: 1 },
  rows: [],
  rowsStartIndex: 0,
  rowIdByIndex: [],
  pinnedTop: [],
  pinnedBottom: [],
  totalCount: 100,
  viewport: {
    scrollTop: 0,
    scrollLeft: 0,
    containerHeight: 200,
    containerWidth: 600,
    rowHeight: 32,
  },
  columnLayout: {
    visibleStart: [],
    visibleMain: [],
    visibleEnd: [],
    hidden: [],
    widths: {},
    totalWidth: 800,
  },
  highlights: new Map(),
  selection: Sel.fromIds([]),
};

const interactions: GridInteractionHandlers = {
  onViewportKeyDown: () => {},
  onRowClick: () => {},
  onCellPointerDown: () => {},
};

describe("<Viewport>", () => {
  it("projects scroll offsets back into the GridApi viewport", () => {
    const setViewport = vi.fn();
    const api = {
      getKeepOnTopIds: () => NO_IDS,
      subscribe: () => () => {},
      getSnapshot: () => snapshot,
      getSelectionCount: () => ({ value: 0, precision: "exact" }),
      getState: () => ({ expandedDetail: [] }),
      setViewport,
      focusCell: () => ({ ok: true, value: undefined }),
    } as unknown as GridApi<Row>;

    render(
      <BMeshProvider value={{ api, customRenderers: {} } as never}>
        <RowElementMapProvider value={new Map()}>
          <Viewport<Row> interactions={interactions} />
        </RowElementMapProvider>
      </BMeshProvider>,
    );

    const viewport = screen.getByRole("rowgroup");
    viewport.scrollTop = 64;
    viewport.scrollLeft = 24;
    fireEvent.scroll(viewport);

    expect(setViewport).toHaveBeenCalledWith({ scrollTop: 64, scrollLeft: 24 });
  });

  it("applies a programmatic viewport.scrollTop to the DOM container", () => {
    const programmaticSnapshot: GridSnapshot<Row> = {
      ...snapshot,
      viewport: { ...snapshot.viewport, scrollTop: 320 },
    };
    const api = {
      getKeepOnTopIds: () => NO_IDS,
      subscribe: () => () => {},
      getSnapshot: () => programmaticSnapshot,
      getSelectionCount: () => ({ value: 0, precision: "exact" }),
      getState: () => ({ expandedDetail: [] }),
      setViewport: vi.fn(),
      focusCell: () => ({ ok: true, value: undefined }),
    } as unknown as GridApi<Row>;

    render(
      <BMeshProvider value={{ api, customRenderers: {} } as never}>
        <RowElementMapProvider value={new Map()}>
          <Viewport<Row> interactions={interactions} />
        </RowElementMapProvider>
      </BMeshProvider>,
    );

    const container = document.querySelector(".bmesh-viewport") as HTMLElement;
    expect(container.scrollTop).toBe(320);
  });

  it("sizes the spacer from total rows, row height, and total column width", () => {
    const api = {
      getKeepOnTopIds: () => NO_IDS,
      subscribe: () => () => {},
      getSnapshot: () => snapshot,
      getSelectionCount: () => ({ value: 0, precision: "exact" }),
      getState: () => ({ expandedDetail: [] }),
      setViewport: vi.fn(),
      focusCell: () => ({ ok: true, value: undefined }),
    } as unknown as GridApi<Row>;

    render(
      <BMeshProvider value={{ api, customRenderers: {} } as never}>
        <RowElementMapProvider value={new Map()}>
          <Viewport<Row> interactions={interactions} />
        </RowElementMapProvider>
      </BMeshProvider>,
    );

    const spacer = screen
      .getByRole("rowgroup")
      .querySelector<HTMLElement>(".bmesh-viewport-spacer");
    expect(spacer?.style.height).toBe("3200px");
    expect(spacer?.style.width).toBe("800px");
  });

  it("includes detail render-row height in the spacer", () => {
    const row = { id: "r1" };
    const snapshotWithDetail = {
      ...snapshot,
      rows: [
        { kind: "data", rowId: "r1", row },
        { kind: "detail", rowId: "detail:r1", parentRowId: "r1", row },
      ],
      rowsStartIndex: 4,
      rowsStartOffset: 224,
      rowIdByIndex: ["r1", "detail:r1"],
      totalCount: 1,
      renderRowMetrics: {
        totalHeight: 128,
        offsets: [0, 32],
        heights: [32, 96],
      },
    } satisfies GridSnapshot<Row>;
    const api = {
      getKeepOnTopIds: () => NO_IDS,
      subscribe: () => () => {},
      getSnapshot: () => snapshotWithDetail,
      getSelectionCount: () => ({ value: 0, precision: "exact" }),
      getState: () => ({ expandedDetail: ["r1"] }),
      setViewport: vi.fn(),
      getRow: () => row,
      getFormattedCellValue: () => "",
      subscribeCell: () => () => {},
      subscribeRow: () => () => {},
      focusCell: () => ({ ok: true, value: undefined }),
    } as unknown as GridApi<Row>;

    render(
      <BMeshProvider value={{ api, customRenderers: {} } as never}>
        <RowElementMapProvider value={new Map()}>
          <Viewport<Row> interactions={interactions} />
        </RowElementMapProvider>
      </BMeshProvider>,
    );

    const spacer = screen
      .getByRole("rowgroup")
      .querySelector<HTMLElement>(".bmesh-viewport-spacer");
    expect(spacer?.style.height).toBe("352px");
  });

  it("uses snapshot scrollHeight when detail rows make the scroll extent taller than totalCount", () => {
    const row = { id: "r1" };
    const snapshotWithDetail = {
      ...snapshot,
      rows: [
        { kind: "data", rowId: "r1", row },
        { kind: "detail", rowId: "detail:r1", parentRowId: "r1", row },
      ],
      rowIdByIndex: ["r1", "detail:r1"],
      totalCount: 100,
      scrollHeight: 3264,
      renderRowMetrics: {
        totalHeight: 128,
        offsets: [0, 32],
        heights: [32, 96],
      },
    } satisfies GridSnapshot<Row>;
    const api = {
      getKeepOnTopIds: () => NO_IDS,
      subscribe: () => () => {},
      getSnapshot: () => snapshotWithDetail,
      getSelectionCount: () => ({ value: 0, precision: "exact" }),
      getState: () => ({ expandedDetail: ["r1"] }),
      setViewport: vi.fn(),
      getRow: () => row,
      getFormattedCellValue: () => "",
      subscribeCell: () => () => {},
      subscribeRow: () => () => {},
      focusCell: () => ({ ok: true, value: undefined }),
    } as unknown as GridApi<Row>;

    render(
      <BMeshProvider value={{ api, customRenderers: {} } as never}>
        <RowElementMapProvider value={new Map()}>
          <Viewport<Row> interactions={interactions} />
        </RowElementMapProvider>
      </BMeshProvider>,
    );

    const spacer = screen
      .getByRole("rowgroup")
      .querySelector<HTMLElement>(".bmesh-viewport-spacer");
    expect(spacer?.style.height).toBe("3264px");
  });
});
