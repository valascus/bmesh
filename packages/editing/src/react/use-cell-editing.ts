import { isRowLocked } from "@bmesh/react";
import type { GridApi } from "@bmesh/core";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  createSession,
  type CreateEditSessionOptions,
  type EditSession,
} from "../cell/cell-session";
import type { EditChannel } from "../cell/edit-channel";
import { createGridEditing, type GridCellEditing } from "./grid-editing";

/** With an `api` over an adapter that the app connects to a `channel` of its own. */
export type UseCellEditingOptions<TRow> = Omit<CreateEditSessionOptions<TRow>, "mode">;
/** For `useGridApi({ editing })`, which connects the adapter. */
export type CellEditingOptions<TRow> = Omit<UseCellEditingOptions<TRow>, "api" | "channel">;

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
  const make = (
    own: GridApi<TRow>,
    ownChannel: EditChannel<TRow>,
    given: () => CellEditingOptions<TRow>,
  ): EditSession<TRow> =>
    createSession<TRow>(
      {
        api: own,
        channel: ownChannel,
        isRowLocked: (row) => isRowLocked(own, row) || given().isRowLocked?.(row) === true,
      },
      given,
    );
  // State, not a memo: it has what the user typed.
  const [editing] = useState(() => createGridEditing(latest, make));
  // The session of an `api` of before keeps the options that it had last: they may be about other data.
  const own = useMemo(() => {
    const box = { current: options };
    return api && { box, session: make(api, channel!, () => box.current) };
  }, [api, channel]);
  useLayoutEffect(() => {
    latest.current = options;
    if (own) own.box.current = options;
  });
  return own?.session ?? editing;
}
