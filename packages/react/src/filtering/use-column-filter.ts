import type { AdapterResult, ColumnFilterModel, GridApi, NormalizedColumn } from "@bmesh/core";
import type { ColumnFilterSlotContext, MessageReader } from "../types/bmesh-props";
import { readMessage } from "../i18n/read-message";
import { useGridSnapshot } from "../hooks/use-grid-snapshot";
import { useCallback } from "react";

const headerText = <TRow>(column: NormalizedColumn<TRow>): string => {
  if (column.kind === "schema") return column.overlay?.header ?? column.column.header ?? column.id;
  return column.overlay.header ?? column.id;
};

export const useColumnFilter = <TRow>(
  api: GridApi<TRow>,
  column: NormalizedColumn<TRow>,
): ColumnFilterSlotContext<TRow> => {
  const snapshot = useGridSnapshot(api);
  const messages: MessageReader = (key, fallback) => readMessage(snapshot.messages, key, fallback);
  const setModel = useCallback(
    // The filter editor is the input path: debounced (§6.4(b)).
    (model: ColumnFilterModel | null): AdapterResult<void> =>
      api.setColumnFilter(column.id, model, { debounce: true }),
    [api, column.id],
  );

  return {
    api,
    snapshot,
    column,
    label: headerText(column),
    model: snapshot.columnFilters?.[column.id],
    operators: api.getEffectiveFilterOperators(column.id),
    messages,
    setModel,
  };
};
