import { isRowLocked } from "@bmesh/react";
import { useLayoutEffect, useMemo, useRef } from "react";
import {
  createRowSession,
  type CreateRowSessionOptions,
  type RowSession,
} from "../row/row-session";

export type UseRowEditingOptions<TRow> = CreateRowSessionOptions<TRow>;

/**
 * One session for the grid's lifetime. The options may change on every render: the session reads the newest
 * ones, and only another `api` or `rows` makes a new session. Keep `editors` the same object while it says the
 * same: another one makes the fields anew.
 *
 * A row is locked when `interaction.isRowLocked` of the grid says so, or `isRowLocked` here.
 */
export const useRowEditing = <TRow extends object>(
  options: UseRowEditingOptions<TRow>,
): RowSession<TRow> => {
  const { api, rows } = options;
  const latest = useRef(options);
  useLayoutEffect(() => {
    latest.current = options;
  });
  return useMemo(() => {
    const { newRow } = latest.current;
    return createRowSession<TRow>({
      api,
      rows,
      ...(newRow && { newRow: () => latest.current.newRow!() }),
      isRowLocked: (row) => isRowLocked(api, row) || latest.current.isRowLocked?.(row) === true,
      get editors() {
        return latest.current.editors!;
      },
      get reopenInvalid() {
        return latest.current.reopenInvalid!;
      },
    });
  }, [api, rows]);
};
