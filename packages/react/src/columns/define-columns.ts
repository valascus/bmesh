import type {
  ActionsColumnDef,
  ColumnDef,
  CustomColumnDef,
  FieldBackedColumnDef,
} from "@bmesh/core";
import type { ReactNode } from "react";
import type { CellRendererProps, ReactColumnOverlay } from "../types/react-column-overlay";

/** A column of one list for both: the definition that the adapter reads, and how the grid shows it. */
export type DataColumn<TRow> = ColumnDef<TRow> & ReactColumnOverlay<TRow>;

/** `Field`, in a form that the compiler can read for the row of a generic component too. */
type FieldName<TRow> = keyof TRow & string;
/** `Omit` for each member of a union. */
type Without<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type Look<TRow> = Omit<ReactColumnOverlay<TRow>, keyof ColumnDef<TRow> | "actions" | "subtype">;

/** A column with a `field`: its `id` is the field when it has none, and `value` is what the field holds. */
type FieldColumn<TRow, K extends FieldName<TRow>> = Without<
  FieldBackedColumnDef<TRow>,
  "id" | "field" | "valueGetter"
> &
  Omit<Look<TRow>, "renderCell"> & {
    readonly id?: string;
    readonly field: K;
    /** The field wins: a getter beside it would never be called. */
    readonly valueGetter?: never;
    readonly renderCell?: (props: CellRendererProps<TRow, TRow[K]>) => ReactNode;
  };

/** A column without a `field`. */
type OtherColumn<TRow> = Without<ActionsColumnDef<TRow> | CustomColumnDef<TRow>, "field"> &
  Look<TRow> & { readonly field?: never };

/**
 * What `defineColumns` takes. The columns without a field are said for each field too: beside the mapped
 * type, and not in it, the compiler finds no member for the row of a generic component.
 */
export type ColumnInput<TRow> = {
  [K in FieldName<TRow>]: FieldColumn<TRow, K> | OtherColumn<TRow>;
}[FieldName<TRow>];

/**
 * One list of columns, for the adapter and for the grid: `defineColumns<Payment>([{ field: "payee",
 * type: "string" }])`. It fills the `id` with the `field`, and `value` in `renderCell` has the type of the
 * field. The result is a plain list. Make it outside of the component, or once.
 */
export const defineColumns = <TRow>(
  columns: readonly ColumnInput<TRow>[],
): readonly DataColumn<TRow>[] =>
  columns.map((column) => ({ id: column.field, ...column }) as unknown as DataColumn<TRow>);
