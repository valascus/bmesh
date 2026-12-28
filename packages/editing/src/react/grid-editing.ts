/**
 * Cell editing that is there before its grid: what `useCellEditing` returns without an `api`. The grid
 * is made over an adapter that is connected here, and gets an edit session of its own with it. A new api
 * (another `gridKey`, a grid that `<Activity>` shows again) gets a new one, and what the last one could not
 * save goes along.
 */
import type { GridEditing } from "@bmesh/react";
import { err, gridError, type GridApi } from "@bmesh/core";
import {
  moveEdits,
  type CellEditView,
  type EditSession,
  type EditSessionEvent,
} from "../cell/cell-session";
import { createEditChannel, type EditChannel } from "../cell/edit-channel";

/** An `EditSession` for the grid that gets it as its option `editing`. */
export interface GridCellEditing<TRow> extends EditSession<TRow>, GridEditing<TRow> {
  /** @internal The session and the channel of one grid; undefined for a grid that has not this `editing`. */
  _on(api: GridApi<TRow>): GridParts<TRow> | undefined;
}
interface GridParts<TRow> {
  readonly session: EditSession<TRow>;
  readonly channel: EditChannel<TRow>;
}

export const createGridEditing = <TRow>(
  makeSession: (api: GridApi<TRow>, channel: EditChannel<TRow>) => EditSession<TRow>,
): GridCellEditing<TRow> => {
  /** The same object each time, for `useSyncExternalStore`. */
  const nothing: CellEditView<TRow> = { editor: undefined, marks: [], hidden: [] };
  // Also of grids that were made and never shown: they go with their api.
  const parts = new WeakMap<GridApi<TRow>, GridParts<TRow>>();
  const shown = new Set<EditSession<TRow>>();
  /** Of the grid that was here before, until the next one comes. */
  let last: EditSession<TRow> | undefined;
  /** Two grids at once had it: from then on nobody can say which one comes after which. */
  let isShared = false;
  const listeners = new Set<() => void>();
  const eventListeners = new Set<(event: EditSessionEvent) => void>();
  const notify = (): void => {
    for (const listener of Array.from(listeners)) listener();
  };
  /** The methods are about one grid: with none or with two there is nothing that they could mean. */
  const one = (): EditSession<TRow> | undefined => (shown.size === 1 ? [...shown][0] : undefined);
  /** For the questions whether something is not saved, which two grids can answer together. */
  const all = (): EditSession<TRow>[] => [...shown, ...(last ? [last] : [])];
  const done = (): Promise<boolean> => Promise.resolve(shown.size === 0);

  return {
    connectGrid(adapter, make) {
      const channel = createEditChannel<TRow>();
      const api = make(channel.connect(adapter));
      const { setAdapter } = api;
      api.setAdapter = (next, columns) => setAdapter(channel.connect(next), columns);
      parts.set(api, { session: makeSession(api, channel), channel });
      return api;
    },
    bindGrid(api) {
      const { session } = parts.get(api)!;
      shown.add(session);
      if (shown.size > 1 && !isShared) {
        isShared = true;
        if (typeof process !== "undefined" && process.env.NODE_ENV !== "production") {
          console.error(
            "[bmesh] Two grids have the same `editing`. Each edits its own cells, but the methods of `editing` do nothing. Call useCellEditing once for each grid.",
          );
        }
      }
      // React's strict mode takes a grid away and brings the same one back.
      if (last !== undefined && last !== session && !isShared) moveEdits(last, session);
      last = undefined;
      const offs = [
        session.subscribe(notify),
        session.onEvent((event) => {
          for (const listener of Array.from(eventListeners)) listener(event);
        }),
      ];
      notify();
      return () => {
        for (const off of offs) off();
        shown.delete(session);
        if (!isShared) last = session;
        notify();
      };
    },
    _on: (api) => parts.get(api),
    mode: "cell",
    get editTriggers() {
      return one()?.editTriggers ?? [];
    },
    attach: () => one()?.attach() ?? (() => {}),
    getEditing: () => all().flatMap((session) => session.getEditing()),
    isDirty: (rowId) => all().some((session) => session.isDirty(rowId)),
    beginEdit: (rowId, options) =>
      one()?.beginEdit(rowId, options) ??
      err(
        gridError(
          "lifecycle",
          `${shown.size} grids have this \`editing\`, not one: see useGridApi({ editing }).`,
        ),
      ),
    commit: (source) => one()?.commit(source) ?? done(),
    commitAndMove: (direction) => one()?.commitAndMove(direction) ?? done(),
    cancel: () => one()?.cancel(),
    park: () => one()?.park(),
    discard: (rowId, columnId) => one()?.discard(rowId, columnId) ?? false,
    dismiss: (id) => one()?.dismiss(id),
    setDraft: (value) => one()?.setDraft(value),
    setText: (text) => one()?.setText(text),
    getDraft: () => one()?.getDraft(),
    getMarkedText: (rowId, columnId) => one()?.getMarkedText(rowId, columnId),
    getView: () => one()?.getView() ?? nothing,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    onEvent(listener) {
      eventListeners.add(listener);
      return () => void eventListeners.delete(listener);
    },
    destroy() {
      for (const session of all()) session.destroy();
    },
  };
};
