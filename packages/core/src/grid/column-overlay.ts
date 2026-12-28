import type { ColumnDef, ColumnType, RowAction, ValueGetter } from "../columns/column-def";
import type { BMeshMessages } from "../i18n/messages";
import type { CellFormatConfig } from "./conditional-format";

export interface FormatContext {
  locale: string;
  messages: BMeshMessages;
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
  /** Initial default only, before that of the definition: `false` shows a column that is defined as hidden. */
  hidden?: boolean;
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

  // Conditional formatting (Phase 10). Applied to the public .bmesh-cell box only (ADR-0014).
  cellClassName?: CellFormatConfig<TRow>["cellClassName"];
  cellClassRules?: CellFormatConfig<TRow>["cellClassRules"];
  cellStyle?: CellFormatConfig<TRow>["cellStyle"];

  /**
   * View-only case: id does not match a Schema Column, and `type` is `"actions"`, `"custom"` or
   * `"selection"`. A `"selection"` column (`selectionColumn()` of `@bmesh/react`) is the first of its pane
   * and is not part of a view, a copy or an export. Of a Schema Column it may only be the type it has.
   */
  type?: ColumnType | "selection";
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
