import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { GridApi, GridSnapshot, NormalizedColumn } from "@bgrid/core";
import { BGridProvider } from "../hooks/use-grid-api-context";
import { Header } from "./header";

interface Row {
  id: string;
  amount: number;
  status: string;
}

afterEach(() => cleanup());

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

const makeApi = (sort: readonly { field: keyof Row; direction: "asc" | "desc" }[]) =>
  ({
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    getState: () =>
      ({
        version: 1,
        columns: { order: [], widths: {}, hidden: [], pinned: {} },
        sort,
        expandedGroups: [],
        expandedDetail: [],
        selection: { kind: "explicit", rowIds: [] },
      }) as never,
    focusCell: () => ({ ok: true, value: undefined }),
  }) as unknown as GridApi<Row>;

const api = makeApi([{ field: "amount", direction: "desc" }]);

describe("<Header>", () => {
  it("uses the shared aria-colindex calculation across pinned and main panes", () => {
    render(
      <BGridProvider value={{ api, customRenderers: {} } as never}>
        <Header<Row> />
      </BGridProvider>,
    );

    const headers = screen.getAllByRole("columnheader");
    expect(headers.map((header) => header.getAttribute("aria-colindex"))).toEqual(["1", "2", "3"]);
    expect(screen.getByText("amount").getAttribute("aria-sort")).toBe("descending");
  });

  it("marks unsorted columns with aria-sort none", () => {
    render(
      <BGridProvider value={{ api: makeApi([]), customRenderers: {} } as never}>
        <Header<Row> />
      </BGridProvider>,
    );

    expect(screen.getByText("amount").getAttribute("aria-sort")).toBe("none");
  });
});
