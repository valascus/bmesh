import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GridApi, GridSnapshot } from "@hbfs-grid/core";
import { HBFSGridProvider } from "../hooks/use-grid-api-context";
import { GridView } from "./grid-view";

interface Row {
  id: string;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const snapshot: GridSnapshot<Row> = {
  queryState: { kind: "success", viewQueryKey: "v", fetchedAt: 1 },
  rows: [{ kind: "data", rowId: "r1", row: { id: "r1" } }],
  rowsStartIndex: 0,
  rowIdByIndex: ["r1"],
  pinnedTop: [],
  pinnedBottom: [],
  totalCount: 1,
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
    totalWidth: 0,
  },
  highlights: new Map(),
  selection: { kind: "explicit", rowIds: new Set() },
};

describe("<GridView>", () => {
  it("reports aria-rowcount with pinned rows included", () => {
    const nextSnapshot: GridSnapshot<Row> = {
      ...snapshot,
      pinnedTop: [{ id: "top" }],
      pinnedBottom: [{ id: "bottom-1" }, { id: "bottom-2" }],
    };
    const api = {
      subscribe: () => () => {},
      subscribeCell: () => () => {},
      subscribeRow: () => () => {},
      getSnapshot: () => nextSnapshot,
      getRow: () => ({ id: "r1" }),
      getRowId: (row: Row) => row.id,
      getState: () =>
        ({
          version: 3,
          columns: { order: [], widths: {}, hidden: [], pinned: {} },
          sort: [],
          expandedGroups: [],
          expandedDetail: [],
          selection: { kind: "explicit", rowIds: [] },
        }) as never,
      getFormattedCellValue: () => "",
      setViewport: () => ({ ok: true }),
      focusCell: () => ({ ok: true, value: undefined }),
      events: {
        selectionChange: { subscribe: () => () => {} },
        sortChange: { subscribe: () => () => {} },
      },
      _ackScrollRequest: () => {},
      _ackFocusRequest: () => {},
    } as unknown as GridApi<Row>;

    render(
      <HBFSGridProvider value={{ api, customRenderers: {} } as never}>
        <GridView<Row> api={api} slots={{}} />
      </HBFSGridProvider>,
    );

    expect(screen.getByRole("grid").getAttribute("aria-rowcount")).toBe("5");
  });

  it("announces the initial successful load and clears the live region", () => {
    vi.useFakeTimers();
    const api = {
      subscribe: () => () => {},
      subscribeCell: () => () => {},
      subscribeRow: () => () => {},
      getSnapshot: () => snapshot,
      getRow: () => ({ id: "r1" }),
      getState: () =>
        ({
          version: 1,
          columns: { order: [], widths: {}, hidden: [], pinned: {} },
          sort: [],
          expandedGroups: [],
          expandedDetail: [],
          selection: { kind: "explicit", rowIds: [] },
        }) as never,
      getFormattedCellValue: () => "",
      setViewport: () => ({ ok: true }),
      focusCell: () => ({ ok: true, value: undefined }),
      events: {
        selectionChange: { subscribe: () => () => {} },
        sortChange: { subscribe: () => () => {} },
      },
      _ackScrollRequest: () => {},
      _ackFocusRequest: () => {},
    } as unknown as GridApi<Row>;

    render(
      <HBFSGridProvider value={{ api, customRenderers: {} } as never}>
        <GridView<Row> api={api} slots={{}} />
      </HBFSGridProvider>,
    );

    expect(screen.getByRole("status").textContent).toBe("1 row loaded");
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("uses role=grid when flat and role=treegrid when rows are expandable", () => {
    const makeApi = (groupBy?: unknown): GridApi<Row> =>
      ({
        subscribe: () => () => {},
        subscribeCell: () => () => {},
        subscribeRow: () => () => {},
        getSnapshot: () => snapshot,
        getRow: () => ({ id: "r1" }),
        getRowId: (row: Row) => row.id,
        getState: () =>
          ({
            version: 3,
            columns: { order: [], widths: {}, hidden: [], pinned: {} },
            sort: [],
            ...(groupBy ? { groupBy } : {}),
            expandedGroups: [],
            expandedDetail: [],
            selection: { kind: "explicit", rowIds: [] },
          }) as never,
        getFormattedCellValue: () => "",
        setViewport: () => ({ ok: true }),
        focusCell: () => ({ ok: true, value: undefined }),
        events: {
          selectionChange: { subscribe: () => () => {} },
          sortChange: { subscribe: () => () => {} },
        },
        _ackScrollRequest: () => {},
        _ackFocusRequest: () => {},
      }) as unknown as GridApi<Row>;

    const roleOf = (api: GridApi<Row>, slots: Parameters<typeof GridView<Row>>[0]["slots"]) => {
      const { container } = render(
        <HBFSGridProvider value={{ api, customRenderers: {} } as never}>
          <GridView<Row> api={api} slots={slots} />
        </HBFSGridProvider>,
      );
      const root = container.querySelector("[data-hbfs-grid-root]");
      const role = root?.getAttribute("role");
      cleanup();
      return role;
    };

    expect(roleOf(makeApi(), {})).toBe("grid");
    expect(roleOf(makeApi(), { renderDetail: () => null })).toBe("treegrid");
    expect(roleOf(makeApi([{ field: "id" }]), {})).toBe("treegrid");
  });
});
