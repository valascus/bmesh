/**
 * Cell editing that is there before its grid: what `useCellEditing` returns without an `api`. The grid
 * is made over an adapter that is connected here, and gets an edit session of its own with it.
 *
 * A new api (another `gridKey`, a grid that `<Activity>` shows again) gets a new session. What the last one
 * could not save goes along only over the same source, where the same id is the same row. Over any other
 * nothing does: the invoice "r0" of one customer is not that of the next.
 */
import type { GridEditing } from "@bmesh/react";
import { err, gridError, type Adapter, type GridApi } from "@bmesh/core";
import type { CellEditView, EditSession, EditSessionEvent } from "../cell/cell-session";
import { createEditChannel, type EditChannel } from "../cell/edit-channel";
import { createListeners } from "../listeners";

/** An `EditSession` for the grid that gets it as its option `editing`. */
export interface GridCellEditing<TRow> extends EditSession<TRow>, GridEditing<TRow> {
  /** @internal What belongs to one grid; undefined for a grid that has not this `editing`. */
  _on(api: GridApi<TRow>): GridParts<TRow> | undefined;
}
interface GridParts<TRow> {
  readonly session: EditSession<TRow>;
  readonly channel: EditChannel<TRow>;
  /** Two grids with the same one show the same rows. */
  source: unknown;
}
interface Grid<TRow, TOptions> extends GridParts<TRow> {
  /** The options that it had last: set while it is not on the page. */
  kept: TOptions | undefined;
}

/** The methods that are about one grid: with none or with two there is nothing that they could mean. */
type Act =
  | "attach"
  | "beginEdit"
  | "commit"
  | "commitAndMove"
  | "cancel"
  | "park"
  | "discard"
  | "dismiss"
  | "setDraft"
  | "setText"
  | "getDraft"
  | "getMarkedText"
  | "getView";

/** The name that the adapter gives its data, or else the adapter that the app made. */
const sourceOf = (adapter: Pick<Adapter<never>, "sourceId">): unknown =>
  adapter.sourceId ?? adapter;

/** `latest`: the options of the last render. A grid keeps those that it had when it went. */
export const createGridEditing = <TRow, TOptions>(
  latest: { readonly current: TOptions },
  makeSession: (
    api: GridApi<TRow>,
    channel: EditChannel<TRow>,
    given: () => TOptions,
  ) => EditSession<TRow>,
): GridCellEditing<TRow> => {
  // Also of grids that were made and never shown: they go with their api.
  const parts = new WeakMap<GridApi<TRow>, Grid<TRow, TOptions>>();
  const shown = new Set<Grid<TRow, TOptions>>();
  /** Grids that went, until it is known what becomes of their edits. */
  const gone = new Set<Grid<TRow, TOptions>>();
  /** Development only: that two grids have it. */
  let isSaid = false;
  const views = createListeners();
  const events = createListeners<[EditSessionEvent]>();
  const sessions = (): EditSession<TRow>[] => [...shown, ...gone].map(({ session }) => session);

  /** `next`: a grid that is new, and reads its rows after this. Without it: one that is there already. */
  const passOn = (next?: GridParts<TRow>): void => {
    for (const from of shown.size > 0 ? gone : []) {
      const to = [next, ...shown].find((each) => each?.source === from.source);
      if (to !== undefined) from.session._inside!.moveTo(to.session, to !== next);
      else if (next !== undefined) continue; // another new one may come with the same commit
      else {
        // A dev server puts the value in place and defines no `process`: so not asked for first.
        try {
          if (process.env.NODE_ENV !== "production") {
            const count = from.session
              .getEditing()
              .filter(({ phase }) => phase === "draft" || phase === "error").length;
            if (count > 0) {
              console.warn(
                `[bmesh] ${count} edited cells were not saved and are gone with their grid: the one that is shown now has another source. Ask the user before you change to other data, see editing.isDirty and editing.getEditing.`,
              );
            }
          }
        } catch {
          // Neither a bundler nor Node: no warnings.
        }
      }
      gone.delete(from);
    }
  };
  /** After the commit: React's strict mode takes a grid away and brings the same one back at once. */
  const passOnLater = (): void =>
    queueMicrotask(() => {
      if (gone.size === 0 || shown.size === 0) return;
      passOn();
      views.tell();
    });

  const none: { readonly [K in Act]: () => ReturnType<EditSession<TRow>[K]> | undefined } = {
    attach: () => () => {},
    beginEdit: () =>
      err(
        gridError(
          "lifecycle",
          `${shown.size} grids have this \`editing\`, not one: see useGridApi({ editing }).`,
        ),
      ),
    commit: () => Promise.resolve(shown.size === 0),
    commitAndMove: () => none.commit(),
    cancel() {},
    park() {},
    discard: () => false,
    dismiss() {},
    setDraft() {},
    setText() {},
    getDraft() {},
    getMarkedText: () => undefined,
    getView: () => nothing,
  };
  /** The same object each time, for `useSyncExternalStore`. */
  const nothing: CellEditView<TRow> = { editor: undefined, marks: [], hidden: [] };
  const acts = {} as Pick<EditSession<TRow>, Act>;
  for (const name of Object.keys(none) as Act[]) {
    acts[name] = (...args: unknown[]): never => {
      const [own] = shown;
      const act = shown.size === 1 ? own!.session[name] : none[name];
      return (act as (...args: unknown[]) => never)(...args);
    };
  }

  return {
    ...acts,
    connectGrid(adapter, make) {
      const channel = createEditChannel<TRow>();
      const api = make(channel.connect(adapter));
      const { setAdapter } = api;
      const session = makeSession(api, channel, () => own.kept ?? latest.current);
      const own: Grid<TRow, TOptions> = {
        session,
        channel,
        source: sourceOf(adapter),
        kept: undefined,
      };
      parts.set(api, own);
      api.setAdapter = (next, columns) => {
        const swapped = setAdapter(channel.connect(next), columns);
        if (swapped.ok) own.source = sourceOf(next);
        return swapped;
      };
      return api;
    },
    bindGrid(api) {
      const own = parts.get(api)!;
      const { session } = own;
      own.kept = undefined;
      shown.add(own);
      try {
        if (process.env.NODE_ENV !== "production" && shown.size > 1 && !isSaid) {
          isSaid = true;
          console.error(
            "[bmesh] Two grids have the same `editing`. Each edits its own cells, but until one of them goes the methods of `editing` do nothing. Call useCellEditing once for each grid.",
          );
        }
      } catch {
        // As above.
      }
      if (!gone.delete(own)) passOn(own);
      const offs = [session.subscribe(views.tell), session.onEvent(events.tell)];
      passOnLater();
      views.tell();
      return () => {
        for (const off of offs) off();
        own.kept = latest.current;
        shown.delete(own);
        gone.add(own);
        passOnLater();
        views.tell();
      };
    },
    _on: (api) => parts.get(api),
    mode: "cell",
    get editTriggers() {
      return [...shown][0]?.session.editTriggers ?? []; // the options are the same for all
    },
    getEditing: () => sessions().flatMap((session) => session.getEditing()),
    isDirty: (rowId) => sessions().some((session) => session.isDirty(rowId)),
    subscribe: views.add,
    onEvent: events.add,
    destroy() {
      for (const session of sessions()) session.destroy();
    },
  };
};
