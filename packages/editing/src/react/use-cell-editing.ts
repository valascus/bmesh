import { isRowLocked } from "@bmesh/react";
import { useLayoutEffect, useMemo, useRef } from "react";
import {
  createEditSession,
  type CreateEditSessionOptions,
  type EditSession,
} from "../cell/cell-session";

export type UseCellEditingOptions<TRow> = Omit<CreateEditSessionOptions<TRow>, "mode">;

/**
 * One edit session for the grid's lifetime. The options may change on every render: the session
 * reads the newest ones, and only another `api` or `channel` makes a new session.
 *
 * A row is locked when `interaction.isRowLocked` of the grid says so, or `isRowLocked` here.
 */
export const useCellEditing = <TRow>(options: UseCellEditingOptions<TRow>): EditSession<TRow> => {
  const { api, channel } = options;
  const latest = useRef(options);
  useLayoutEffect(() => {
    latest.current = options;
  });
  return useMemo(() => {
    const read = <K extends keyof UseCellEditingOptions<TRow>>(
      key: K,
    ): UseCellEditingOptions<TRow>[K] => latest.current[key];
    return createEditSession<TRow>({
      api,
      channel,
      mode: "cell",
      onCellEdit: (request) => latest.current.onCellEdit(request),
      isEditable: (rowId, columnId) => read("isEditable")?.(rowId, columnId) !== false,
      isRowLocked: (row) => isRowLocked(api, row) || read("isRowLocked")?.(row) === true,
      validateCell: (value, row, columnId) => read("validateCell")?.(value, row, columnId),
      get readRow() {
        return read("readRow")!;
      },
      get rowName() {
        return read("rowName")!;
      },
      get editors() {
        return read("editors")!;
      },
      get afterEdit() {
        return read("afterEdit")!;
      },
      get saveTimeout() {
        return read("saveTimeout")!;
      },
      get editTriggers() {
        return read("editTriggers")!;
      },
    });
  }, [api, channel]);
};
