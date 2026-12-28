/**
 * Test-only: how the grids of the harnesses get their editing. "channel": the app connects the adapter and
 * makes the session, as a page without React does. "editing": as `useGridApi({ editing })` does it, and the
 * session of the harness is what `useCellEditing({ onCellEdit })` returns. A `*.entry.test.ts` runs the
 * tests of another file over the second one.
 */
import type { Adapter, GridApi } from "@bmesh/core";
import { createGridEditing } from "../react/grid-editing";
import {
  createEditSession,
  createSession,
  type CreateEditSessionOptions,
  type EditSession,
} from "./cell-session";
import { createEditChannel, type EditChannel } from "./edit-channel";

let entry: "channel" | "editing" = "channel";
export const useEditingEntry = (): void => {
  entry = "editing";
};
export const isEditingEntry = (): boolean => entry === "editing";

export interface Entry<TRow> {
  readonly api: GridApi<TRow>;
  readonly channel: EditChannel<TRow>;
  /** An adapter as the app gives it to `api.setAdapter`. */
  connect(adapter: Adapter<TRow>): Adapter<TRow>;
  /**
   * Another grid, as React makes it for a new `gridKey`: the old one goes and the new one starts in one commit.
   * Of the "editing" entry only.
   */
  renew(adapter: Adapter<TRow>): Pick<Entry<TRow>, "api" | "channel">;
  /** To be called once for a grid: a second call has the options of a later render. */
  session(
    options: Omit<CreateEditSessionOptions<TRow>, "api" | "channel" | "mode">,
  ): EditSession<TRow>;
}

export const openEntry = <TRow>(
  adapter: Adapter<TRow>,
  make: (adapter: Adapter<TRow>, enabled: boolean) => GridApi<TRow>,
): Entry<TRow> => {
  if (entry === "channel") {
    const channel = createEditChannel<TRow>();
    const api = make(channel.connect(adapter), true);
    return {
      api,
      channel,
      connect: (next) => channel.connect(next),
      renew: () => {
        throw new Error("An app without `useGridApi` makes its grids and sessions itself.");
      },
      session: (options) => createEditSession({ ...options, api, channel, mode: "cell" }),
    };
  }
  // The hook has the options before the grid; here they come after it.
  const latest = { current: {} as Parameters<Entry<TRow>["session"]>[0] };
  const editing = createGridEditing<TRow, typeof latest.current>(latest, (api, channel, given) =>
    createSession(
      { api, channel, isRowLocked: (row) => given().isRowLocked?.(row) === true },
      given,
    ),
  );
  let api = editing.connectGrid(adapter, (own) => make(own, true));
  let unbind = editing.bindGrid(api);
  return {
    api,
    channel: editing._on(api)!.channel,
    connect: (next) => next,
    renew(next) {
      const old = api;
      api = editing.connectGrid(next, (own) => make(own, false));
      const { session, channel } = editing._on(api)!;
      // As the effects of `<CellEditing>` and `useGridApi` run: first all that ends, then all that begins.
      editing._on(old)!.session.attach()();
      unbind();
      old.stop();
      queueMicrotask(() => old.destroy());
      session.attach();
      unbind = editing.bindGrid(api);
      api.start();
      return { api, channel };
    },
    session(options) {
      latest.current = options;
      return editing;
    },
  };
};
