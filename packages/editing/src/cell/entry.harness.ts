/**
 * Test-only: how the grids of the harnesses get their editing. "channel": the app connects the adapter and
 * makes the session, as a page without React does. "editing": as `useGridApi({ editing })` does it, and the
 * session of the harness is what `useCellEditing({ onCellEdit })` returns. A `*.entry.test.ts` runs the
 * tests of another file over the second one.
 */
import type { Adapter, GridApi } from "@bmesh/core";
import { createGridEditing } from "../react/grid-editing";
import { createEditSession, type CreateEditSessionOptions, type EditSession } from "./cell-session";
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
  /** To be called once. */
  session(
    options: Omit<CreateEditSessionOptions<TRow>, "api" | "channel" | "mode">,
  ): EditSession<TRow>;
}

export const openEntry = <TRow>(
  adapter: Adapter<TRow>,
  make: (adapter: Adapter<TRow>) => GridApi<TRow>,
): Entry<TRow> => {
  if (entry === "channel") {
    const channel = createEditChannel<TRow>();
    const api = make(channel.connect(adapter));
    return {
      api,
      channel,
      connect: (next) => channel.connect(next),
      session: (options) => createEditSession({ ...options, api, channel, mode: "cell" }),
    };
  }
  let given: Parameters<Entry<TRow>["session"]>[0] | undefined;
  // The hook reads the newest options too: here they come after the grid.
  const late = new Proxy({} as Parameters<Entry<TRow>["session"]>[0], {
    get: (_, key) => Reflect.get(given ?? {}, key),
  });
  const editing = createGridEditing<TRow>((api, channel) =>
    createEditSession(
      new Proxy({ api, channel, mode: "cell" } as CreateEditSessionOptions<TRow>, {
        get: (own, key) => Reflect.get(own, key) ?? Reflect.get(late, key),
      }),
    ),
  );
  const api = editing.connectGrid(adapter, make);
  editing.bindGrid(api);
  return {
    api,
    channel: editing._on(api)!.channel,
    connect: (next) => next,
    session(options) {
      given = options;
      return editing;
    },
  };
};
