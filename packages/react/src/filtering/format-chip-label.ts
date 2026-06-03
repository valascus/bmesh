import {
  defaultFormatValue,
  type ColumnFilterModel,
  type FormatContext,
  type NormalizedColumn,
} from "@hbfs-grid/core";
import type { MessageReader } from "../types/hbfs-grid-props";

export interface FormatChipLabelInput<TRow> {
  column: NormalizedColumn<TRow>;
  model: ColumnFilterModel;
  formatContext: FormatContext;
  messages: MessageReader;
}

const operatorFallbacks = {
  eq: "Equals",
  neq: "Does not equal",
  gt: "Greater than",
  gte: "Greater than or equal",
  lt: "Less than",
  lte: "Less than or equal",
  contains: "Contains",
  startsWith: "Starts with",
  endsWith: "Ends with",
  between: "Between",
  in: "In",
  notIn: "Not in",
  isNull: "Is empty",
  isNotNull: "Is not empty",
} satisfies Record<ColumnFilterModel["op"], string>;

const headerText = <TRow>(column: NormalizedColumn<TRow>): string => {
  if (column.kind === "schema") return column.overlay?.header ?? column.column.header ?? column.id;
  return column.overlay.header ?? column.id;
};

const withoutRowFormatter = <TRow>(column: NormalizedColumn<TRow>): NormalizedColumn<TRow> => {
  if (column.kind === "view-only") return column;
  if (!column.overlay?.formatValue) return column;
  const { formatValue, ...overlay } = column.overlay;
  void formatValue;
  return { ...column, overlay };
};

const dateOnlyValue = (value: unknown): unknown => {
  if (typeof value !== "string") return value;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return value;
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
};

const formatValueForChip = <TRow>(
  value: unknown,
  column: NormalizedColumn<TRow>,
  formatContext: FormatContext,
): string => {
  const displayColumn = withoutRowFormatter(column);
  const displayValue =
    displayColumn.kind === "schema" && displayColumn.column.type === "date"
      ? dateOnlyValue(value)
      : value;
  return defaultFormatValue(displayValue, {} as TRow, displayColumn, formatContext);
};

export const formatChipLabel = <TRow>({
  column,
  model,
  formatContext,
  messages,
}: FormatChipLabelInput<TRow>): string => {
  const columnLabel = headerText(column);
  const operatorLabel = messages(`filter.op.${model.op}`, operatorFallbacks[model.op]);

  switch (model.op) {
    case "isNull":
    case "isNotNull":
      return `${columnLabel} ${operatorLabel}`;
    case "between": {
      const [start, end] = model.value;
      return `${columnLabel} ${operatorLabel} ${formatValueForChip(
        start,
        column,
        formatContext,
      )} - ${formatValueForChip(end, column, formatContext)}`;
    }
    case "in":
    case "notIn":
      return `${columnLabel} ${operatorLabel} ${model.values
        .map((value) => formatValueForChip(value, column, formatContext))
        .join(", ")}`;
    default:
      return `${columnLabel} ${operatorLabel} ${formatValueForChip(
        model.value,
        column,
        formatContext,
      )}`;
  }
};
