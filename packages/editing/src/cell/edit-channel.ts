/**
 * The way a saved row gets into the grid. `GridApi` has no setter for a row: rows come from the
 * adapter only. So the adapter is wrapped, and an edit session hands the server's row to the grid as
 * a `row-update` live patch. That path already has the ordering rules the grid needs: patches keep
 * their order, and an answer that was read before a patch gets the patch too (D-P3-23).
 *
 * The wrapper also sees every patch before the grid does. That tells a deleted row from one that is
 * only not loaded, and lets a row that is being edited keep its place (OD-6).
 */
import type { Adapter, LivePatch, PatchObserver } from "@bmesh/core";

export type RowMovePatch<TRow> = Extract<LivePatch<TRow>, { kind: "row-move" }>;

/** What an edit session does with the live patches of the adapter. */
export interface PatchTap<TRow> {
  /** Called with each batch before the grid gets it; returns what the grid gets. */
  filter(patches: readonly LivePatch<TRow>[]): readonly LivePatch<TRow>[];
}

/**
 * Connects the adapter of one grid to its edit session. Give the grid `connect(adapter)` instead of
 * `adapter`, and the session the channel. Use the same channel for the next adapter of the same grid
 * (`api.setAdapter(channel.connect(next))`).
 */
export interface EditChannel<TRow> {
  connect<TAdapter extends Adapter<TRow>>(adapter: TAdapter): TAdapter;
  /** True while a started grid listens to a connected adapter. */
  isConnected(): boolean;
  /** @internal False when no grid listens. */
  push(patch: LivePatch<TRow>): boolean;
  /** @internal The adapter of the grid has live patches of its own. */
  isLive(): boolean;
  /** @internal One session per channel. */
  tap(tap: PatchTap<TRow>): () => void;
}

export const createEditChannel = <TRow>(): EditChannel<TRow> => {
  const wrapped = new WeakMap<object, object>();
  let current: { readonly observer: PatchObserver<TRow>; readonly live: boolean } | undefined;
  let activeTap: PatchTap<TRow> | undefined;

  const subscribeTo =
    (adapter: Adapter<TRow>) =>
    (observer: PatchObserver<TRow>): (() => void) => {
      const own = { observer, live: adapter.subscribe !== undefined };
      current = own;
      const off = adapter.subscribe?.({
        onPatches(patches) {
          const passed = activeTap === undefined ? patches : activeTap.filter(patches);
          if (passed.length > 0) observer.onPatches?.(passed);
        },
        onInvalidate: (reason) => observer.onInvalidate?.(reason),
      });
      return () => {
        off?.();
        if (current === own) current = undefined;
      };
    };

  return {
    connect<TAdapter extends Adapter<TRow>>(adapter: TAdapter): TAdapter {
      let proxy = wrapped.get(adapter) as TAdapter | undefined;
      if (proxy !== undefined) return proxy;
      const subscribe = subscribeTo(adapter);
      const methods = new Map<PropertyKey, { readonly from: unknown; readonly bound: unknown }>();
      // A proxy, not a copy: an adapter may be a class instance with private fields and with more
      // methods than the contract names.
      proxy = new Proxy(adapter, {
        get(target, key) {
          if (key === "subscribe") return subscribe;
          const value: unknown = Reflect.get(target, key, target);
          if (typeof value !== "function") return value;
          let method = methods.get(key);
          if (method?.from !== value) {
            method = { from: value, bound: value.bind(target) };
            methods.set(key, method);
          }
          return method.bound;
        },
        has: (target, key) => key === "subscribe" || Reflect.has(target, key),
      });
      wrapped.set(adapter, proxy);
      return proxy;
    },
    isConnected: () => current !== undefined,
    push(patch) {
      if (current === undefined) return false;
      current.observer.onPatches?.([patch]);
      return true;
    },
    isLive: () => current?.live === true,
    tap(tap) {
      activeTap = tap;
      return () => {
        if (activeTap === tap) activeTap = undefined;
      };
    },
  };
};
