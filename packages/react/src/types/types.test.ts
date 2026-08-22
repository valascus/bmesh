import { createElement } from "react";
import { describe, expect, it } from "vitest";
import type { Adapter, ColumnOverlay, GridApi } from "@bmesh/core";
import type { BMeshProps, CellRendererProps, ReactColumnOverlay } from "./bmesh-props";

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

describe("BMeshProps XOR typing", () => {
  it("controlled mode forbids inline fields", () => {
    /* @ts-expect-error: cannot supply adapter/getRowId when api is supplied */
    const bad: BMeshProps<Row> = {
      api: {} as GridApi<Row>,
      adapter: {} as Adapter<Row>,
      getRowId: () => "",
    };

    expect(bad).toBeTruthy();
  });

  it("inline mode forbids api", () => {
    /* @ts-expect-error: cannot supply api when adapter is supplied */
    const bad: BMeshProps<Row> = {
      adapter: {} as Adapter<Row>,
      getRowId: () => "",
      api: {} as GridApi<Row>,
    };

    expect(bad).toBeTruthy();
  });

  it("inline mode requires getRowId", () => {
    /* @ts-expect-error: getRowId is required in inline mode */
    const bad: BMeshProps<Row> = { adapter: {} as Adapter<Row> };

    expect(bad).toBeTruthy();
  });

  it("inline mode accepts row-level conditional formatting", () => {
    const good: BMeshProps<Row> = {
      adapter: {} as Adapter<Row>,
      getRowId: () => "",
      rowClassName: "bmesh-row-tone-neutral",
      rowClassRules: { "bmesh-row-tone-danger": (row) => row.amount < 0 },
      rowStyle: (row) => (row.amount < 0 ? { opacity: 0.6 } : {}),
    };

    expect(good).toBeTruthy();
  });
});
