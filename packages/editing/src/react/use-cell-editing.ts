import { isRowLocked } from "@bmesh/react";
import type { GridApi } from "@bmesh/core";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  createEditSession,
  type CreateEditSessionOptions,
  type EditSession,
} from "../cell/cell-session";
import type { EditChannel } from "../cell/edit-channel";
import { createGridEditing, type GridCellEditing } from "./grid-editing";

/** With an `api` over an adapter that the app connects to a `channel` of its own. */
export type UseCellEditingOptions<TRow> = Omit<CreateEditSessionOptions<TRow>, "mode">;
/** For `useGridApi({ editing })`, which connects the adapter. */
export type CellEditingOptions<TRow> = Omit<UseCellEditingOptions<TRow>, "api" | "channel">;

/** Options that the session reads each time that it needs them. */
const LIVE = [
  "readRow",
  "rowName",
  "editors",
  "afterEdit",
  "saveTimeout",
  "editTriggers",
] as const satisfies readonly (keyof CellEditingOptions<unknown>)[];

/**
 * Cell editing for a grid: give what it returns to the grid as `useGridApi({ editing })`, and to
 * `<CellEditing session={editing} />` in it. It is the same object for the life of the component, and has the
 * methods of an `EditSession`. Before the grid is there `beginEdit` returns an error and nothing is
 * being edited. One for each grid. The options may change on every render: the newest ones count.
 *
 * With `api` and `channel` it is the session of a grid that is there already, and only another `api` or
 * `channel` makes a new one.
 *
 * A row is locked when `interaction.isRowLocked` of the grid says so, or `isRowLocked` here.
 */
export function useCellEditing<TRow>(options: UseCellEditingOptions<TRow>): EditSession<TRow>;
export function useCellEditing<TRow>(options: CellEditingOptions<TRow>): GridCellEditing<TRow>;
export function useCellEditing<TRow>(
  options: CellEditingOptions<TRow> & Partial<UseCellEditingOptions<TRow>>,
): EditSession<TRow> {
  const { api, channel } = options;
  const latest = useRef(options);
  /** Of all sessions of this hook: a server that drops an old token must not drop the first save of a new one. */
  const token = useRef(0);
  useLayoutEffect(() => {
    latest.current = options;
  });
  const make = (own: GridApi<TRow>, ownChannel: EditChannel<TRow>): EditSession<TRow> => {
    const live = {} as Pick<CellEditingOptions<TRow>, (typeof LIVE)[number]>;
    for (const key of LIVE) Object.defineProperty(live, key, { get: () => latest.current[key] });
    return createEditSession<TRow>(
      Object.assign(live, {
        api: own,
        channel: ownChannel,
        mode: "cell",
        onCellEdit: (request) =>
          latest.current.onCellEdit({ ...request, token: (token.current += 1) }),
        isEditable: (rowId, columnId) => latest.current.isEditable?.(rowId, columnId) !== false,
        isRowLocked: (row) => isRowLocked(own, row) || latest.current.isRowLocked?.(row) === true,
        validateCell: (value, row, columnId) => latest.current.validateCell?.(value, row, columnId),
      } satisfies CreateEditSessionOptions<TRow>),
    );
  };
  // State, not a memo: it has what the user typed.
  const [editing] = useState(() => createGridEditing(make));
  // `make` reads only refs.
  const session = useMemo(() => api && make(api, channel!), [api, channel]);
  return session ?? editing;
}
