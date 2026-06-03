import { createElement } from "react";
import { describe, expect, it } from "vitest";
import type { Adapter, ColumnOverlay, GridApi } from "@hbfs-grid/core";
import type { HBFSGridProps, CellRendererProps, ReactColumnOverlay } from "./hbfs-grid-props";

interface Row {
  id: string;
  amount: number;
}

describe("ReactColumnOverlay", () => {
  it("extends the core ColumnOverlay structurally", () => {
    const overlay: ReactColumnOverlay<Row> = {
      id: "amount",
      header: "Amount",
      renderCell: ({ value }) => createElement("span", null, String(value)),
    };

    const asCore: ColumnOverlay<Row> = overlay;

    expect(asCore.id).toBe("amount");
  });

  it("CellRendererProps carries value, row, rowId, column, and ctx", () => {
    const renderer = ({ value, rowId, ctx }: CellRendererProps<Row>): string =>
      `${rowId}:${ctx.locale}:${String(value)}`;

    expect(typeof renderer).toBe("function");
  });
});

describe("HBFSGridProps XOR typing", () => {
  it("controlled mode forbids inline fields", () => {
    /* @ts-expect-error: cannot supply adapter/getRowId when api is supplied */
    const bad: HBFSGridProps<Row> = {
      api: {} as GridApi<Row>,
      adapter: {} as Adapter<Row>,
      getRowId: () => "",
    };

    expect(bad).toBeTruthy();
  });

  it("inline mode forbids api", () => {
    /* @ts-expect-error: cannot supply api when adapter is supplied */
    const bad: HBFSGridProps<Row> = {
      adapter: {} as Adapter<Row>,
      getRowId: () => "",
      api: {} as GridApi<Row>,
    };

    expect(bad).toBeTruthy();
  });

  it("inline mode requires getRowId", () => {
    /* @ts-expect-error: getRowId is required in inline mode */
    const bad: HBFSGridProps<Row> = { adapter: {} as Adapter<Row> };

    expect(bad).toBeTruthy();
  });

  it("inline mode accepts row-level conditional formatting", () => {
    const good: HBFSGridProps<Row> = {
      adapter: {} as Adapter<Row>,
      getRowId: () => "",
      rowClassName: "hbfs-grid-row-tone-neutral",
      rowClassRules: { "hbfs-grid-row-tone-danger": (row) => row.amount < 0 },
      rowStyle: (row) => (row.amount < 0 ? { opacity: 0.6 } : {}),
    };

    expect(good).toBeTruthy();
  });
});
