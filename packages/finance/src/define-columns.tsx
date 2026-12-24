import type { ReactColumnOverlay } from "@bmesh/react";
import { ConfidenceCell } from "./confidence-cell";
import { DeltaCell } from "./delta-cell";
import {
  resolveConfidence,
  resolveDelta,
  resolveStatus,
  type StatusValues,
} from "./finance-values";
import { StatusCell } from "./status-cell";
import type { FinanceTone } from "./tones";

export interface DefineStatusColumnConfig {
  id: string;
  values: StatusValues;
  header?: string;
}

export const defineStatusColumn = <TRow,>(
  config: DefineStatusColumnConfig,
): ReactColumnOverlay<TRow> => ({
  id: config.id,
  ...(config.header === undefined ? {} : { header: config.header }),
  // No `type`: these factories overlay a schema column (matching `id`), supplying renderCell +
  // formatValue. A schema-matching overlay must not declare `type` — normalizeColumns rejects it
  // ("cannot override schema type"). `type: "custom"` is only for view-only columns (which require
  // a valueGetter we intentionally do not provide here).
  formatValue: (value) => resolveStatus(value, config.values).text,
  renderCell: ({ value, ctx }) => (
    <StatusCell value={value} values={config.values} messages={ctx.messages} locale={ctx.locale} />
  ),
});

export interface DefineDeltaColumnConfig {
  id: string;
  invert?: boolean;
  tone?: FinanceTone;
  header?: string;
  /**
   * Format the (finite) delta into a display string, e.g. a currency-formatted value. The same
   * string drives the badge text, its aria-label, and the column's formatValue (copy-TSV/CSV/ARIA),
   * so they never diverge. Empty/non-finite values are reported as an empty string.
   */
  format?: (value: number) => string;
}

export const defineDeltaColumn = <TRow,>(
  config: DefineDeltaColumnConfig,
): ReactColumnOverlay<TRow> => {
  const baseOptions = {
    ...(config.invert === undefined ? {} : { invert: config.invert }),
    ...(config.tone === undefined ? {} : { tone: config.tone }),
  };
  // Resolve once with the display string derived from `format` so formatValue + the rendered badge
  // text + aria-label all flow from the same resolveDelta call.
  const resolve = (value: unknown) => {
    const display =
      config.format !== undefined && typeof value === "number" && Number.isFinite(value)
        ? config.format(value)
        : undefined;
    return resolveDelta(value, {
      ...baseOptions,
      ...(display === undefined ? {} : { display }),
    });
  };
  return {
    id: config.id,
    ...(config.header === undefined ? {} : { header: config.header }),
    formatValue: (value) => resolve(value).text,
    renderCell: ({ value, ctx }) => (
      <DeltaCell
        value={value}
        messages={ctx.messages}
        locale={ctx.locale}
        {...(config.invert === undefined ? {} : { invert: config.invert })}
        {...(config.tone === undefined ? {} : { tone: config.tone })}
        {...(config.format !== undefined && typeof value === "number" && Number.isFinite(value)
          ? { text: config.format(value) }
          : {})}
      />
    ),
  };
};

export interface DefineConfidenceColumnConfig {
  id: string;
  header?: string;
}

export const defineConfidenceColumn = <TRow,>(
  config: DefineConfidenceColumnConfig,
): ReactColumnOverlay<TRow> => ({
  id: config.id,
  ...(config.header === undefined ? {} : { header: config.header }),
  formatValue: (value) => resolveConfidence(value).text,
  renderCell: ({ value, ctx }) => (
    <ConfidenceCell value={value} messages={ctx.messages} locale={ctx.locale} />
  ),
});
