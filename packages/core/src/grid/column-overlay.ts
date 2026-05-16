import type { ColumnDef, RowAction, ValueGetter } from "../columns/column-def";

export interface FormatContext {
  locale: string;
  messages: Readonly<Record<string, string>>;
  now(): number;
}

export interface ColumnOverlay<TRow> {
  id: string;

  // Schema-overlay case: id matches an Adapter Schema Column.
  header?: string;
  /** Initial default only — seeds GridState.columns.widths if initialState omits it. */
  width?: number;
  /** Initial default only — seeds GridState.columns.pinned if initialState omits it. */
  pinned?: "start" | "end";
  formatValue?: (
    value: unknown,
    row: TRow,
    col: NormalizedColumn<TRow>,
    ctx: FormatContext,
  ) => string;
  numberFormat?: Intl.NumberFormatOptions;
  dateFormat?: Intl.DateTimeFormatOptions;
  enumLabels?: Record<string, string>;
  booleanLabels?: { true: string; false: string };

  // View-only case: id does not match a Schema Column.
  type?: "actions" | "custom";
  subtype?: string;
  actions?: readonly RowAction<TRow>[];
  valueGetter?: ValueGetter<TRow>;
}

export type NormalizedColumn<TRow> =
  | {
      kind: "schema";
      id: string;
      column: ColumnDef<TRow>;
      overlay?: ColumnOverlay<TRow>;
      copyable: boolean;
    }
  | {
      kind: "view-only";
      id: string;
      overlay: ColumnOverlay<TRow>;
      copyable: boolean;
    };
