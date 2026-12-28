import type { AdapterResult, ColumnFilterModel, GridApi, NormalizedColumn } from "@bmesh/core";
import { columnHeaderOf } from "../columns/column-facts";
import type { ColumnFilterSlotContext, MessageReader } from "../types/bmesh-props";
import { readMessage } from "../i18n/read-message";
import { shallowEqual, useSnapshotSelector } from "../hooks/use-grid-selector";
import { useCallback, useState } from "react";

/**
 * `context` with the `snapshot` of the grid, read when it is asked for. No hook: the compiler does not
 * compile a getter, and would keep what the hook read first.
 */
const withSnapshot = <TRow>(
  context: Omit<ColumnFilterSlotContext<TRow>, "snapshot">,
  reader: { isOfAll: boolean },
): ColumnFilterSlotContext<TRow> => ({
  ...context,
  get snapshot() {
    reader.isOfAll = true;
    return context.api.getSnapshot();
  },
});

/**
 * The model, operators and words of one column's filter. It renders when one of them changes; a
 * component that reads `snapshot` renders with each publication, as that is what it asked for.
 */
export const useColumnFilter = <TRow>(
  api: GridApi<TRow>,
  column: NormalizedColumn<TRow>,
): ColumnFilterSlotContext<TRow> => {
  const [reader] = useState(() => ({ isOfAll: false }));
  const slice = useSnapshotSelector(
    api,
    (snapshot) => ({
      model: snapshot.columnFilters?.[column.id],
      messages: snapshot.messages,
      operators: api.getEffectiveFilterOperators(column.id),
      all: reader.isOfAll ? snapshot : undefined,
    }),
    (a, b) =>
      a.model === b.model &&
      a.messages === b.messages &&
      a.all === b.all &&
      shallowEqual(a.operators, b.operators),
  );
  const messages: MessageReader = (key, fallback) => readMessage(slice.messages, key, fallback);
  const setModel = useCallback(
    // The filter editor is the input path: debounced (§6.4(b)).
    (model: ColumnFilterModel | null): AdapterResult<void> =>
      api.setColumnFilter(column.id, model, { debounce: true }),
    [api, column.id],
  );

  return withSnapshot<TRow>(
    {
      api,
      column,
      label: columnHeaderOf(column),
      model: slice.model,
      operators: slice.operators,
      messages,
      setModel,
    },
    reader,
  );
};
