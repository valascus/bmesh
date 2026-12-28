/** `defineColumns`: one list for the adapter and the grid. The types are checked by `bun run typecheck`. */
import { createCallbackAdapter } from "@bmesh/adapter-kit";
import { InMemoryAdapter, type ColumnDef, type GridApi } from "@bmesh/core";
import { normalizeColumns } from "@bmesh/core/internal";
import { describe, expect, expectTypeOf, it } from "vitest";
import { BMesh } from "../components/bmesh";
import { useGridApi } from "../hooks/use-grid-api";
import { useLocalRows } from "../hooks/use-local-rows";
import { selectionColumn } from "../selection/selection-column";
import type { ReactColumnOverlay } from "../types/react-column-overlay";
import { defineColumns } from "./define-columns";

interface Payment {
  id: string;
  payee: string;
  status: "open" | "paid";
  due: Date | null;
  amount: string;
  count: number;
}
const getRowId = (row: Payment) => row.id;

const columns = defineColumns<Payment>([
  { field: "payee", type: "string", header: "Payee", width: 200 },
  { field: "status", type: "enum", values: ["open", "paid"], editable: true },
  {
    field: "due",
    type: "date",
    timeZone: "UTC",
    renderCell: ({ value }) => {
      expectTypeOf(value).toEqualTypeOf<Date | null>();
      return value?.toISOString();
    },
  },
  {
    field: "amount",
    type: "currency",
    currency: "EUR",
    formatValue: (value) => String(value),
    renderCell: ({ value, row }) => {
      expectTypeOf(value).toEqualTypeOf<string>();
      expectTypeOf(row).toEqualTypeOf<Payment>();
      return <b>{value.trim()}</b>;
    },
  },
  { id: "twice", field: "amount", type: "string", header: "Again" },
  { id: "double", type: "custom", valueGetter: (row) => row.count * 2, renderCell: () => "x" },
  { id: "act", type: "actions", actions: [] },
]);

describe("defineColumns", () => {
  it("fills the id with the field, and leaves one that is given", () => {
    expect(columns.map(({ id }) => id)).toEqual([
      "payee",
      "status",
      "due",
      "amount",
      "twice",
      "double",
      "act",
    ]);
  });

  it("gives a plain list that an adapter and the grid take", () => {
    expectTypeOf(columns).toExtend<readonly ColumnDef<Payment>[]>();
    expectTypeOf(columns).toExtend<readonly ReactColumnOverlay<Payment>[]>();
    const overlays: readonly ReactColumnOverlay<Payment>[] = [selectionColumn(), ...columns];
    const local = new InMemoryAdapter<Payment>({ rows: [], columns, getRowId });
    const server = createCallbackAdapter<Payment>({
      columns,
      getRows: async () => ({ ok: true, value: { kind: "flat", rows: [] } }),
    });
    for (const adapter of [local, server]) {
      expect(normalizeColumns({ schema: adapter.columns, overlays })).toMatchObject({ ok: true });
    }
  });

  it("takes the row of a generic component", () => {
    const listOf = <TRow extends Payment>(more: readonly ColumnDef<TRow>[] = []) => [
      ...defineColumns<TRow>([
        { field: "payee", type: "string", renderCell: ({ value, row }) => `${value}${row.payee}` },
        { id: "twice", type: "custom", valueGetter: (row) => row.count * 2 },
      ]),
      ...more,
    ];
    expect(listOf<Payment>().map(({ id }) => id)).toEqual(["payee", "twice"]);
  });

  it("the grid infers the row beside `selectionColumn()`, and takes definitions written by hand", () => {
    const Page = () => {
      const adapter = useLocalRows({ rows: [], columns, getRowId });
      const byHand: ColumnDef<Payment>[] = [{ id: "payee", field: "payee", type: "string" }];
      const api = useGridApi({ adapter, getRowId, columns: [selectionColumn(), ...columns] });
      expectTypeOf(api).toEqualTypeOf<GridApi<Payment>>();
      const own = useGridApi({ adapter, getRowId, columns: byHand });
      expectTypeOf(own).toEqualTypeOf<GridApi<Payment>>();
      return (
        <>
          <BMesh api={api} />
          <BMesh adapter={adapter} getRowId={getRowId} columns={byHand} />
          <BMesh
            adapter={adapter}
            getRowId={getRowId}
            columns={[selectionColumn<Payment>({ width: 50 }), ...byHand]}
          />
          <BMesh adapter={adapter} getRowId={getRowId} columns={[selectionColumn(), ...columns]} />
        </>
      );
    };
    expect(Page).toBeTypeOf("function");
  });

  it("refuses at compile time what cannot work", () => {
    const wrong = () => [
      defineColumns<Payment>([
        {
          field: "amount",
          type: "string",
          // @ts-expect-error: `amount` is a text
          renderCell: ({ value }) => value.toFixed(),
        },
      ]),
      // @ts-expect-error: no such field
      defineColumns<Payment>([{ field: "nope", type: "string" }]),
      // @ts-expect-error: the field wins, so the getter would never be called
      defineColumns<Payment>([{ field: "payee", type: "string", valueGetter: () => 1 }]),
      // @ts-expect-error: a column without a field needs an id
      defineColumns<Payment>([{ type: "custom", valueGetter: () => 1 }]),
      // @ts-expect-error: an enum says its values
      defineColumns<Payment>([{ field: "status", type: "enum" }]),
    ];
    expect(wrong).toBeTypeOf("function");
  });
});
