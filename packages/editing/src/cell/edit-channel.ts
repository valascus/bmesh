/**
 * The way a saved row gets into the grid. `GridApi` has no setter for a row: rows come from the
 * adapter only. So the adapter is wrapped, and an edit session hands the server's row to the grid as
 * a `row-update` live patch. That path already has the ordering rules the grid needs: patches keep
 * their order, and an answer that was read before a patch gets the patch too (D-P3-23).
 *
 * The wrapper also sees every patch and every answer before the grid does. That tells a deleted row
 * from one that is only not loaded, and tells the session what the server said about a row, and when
 * it was asked. Patches are never kept back.
 */
import {
  err,
  gridError,
  ok,
  type Adapter,
  type FetchReason,
  type GetRowsResponse,
  type GetRowsResult,
  type GridApi,
  type LivePatch,
  type OffsetRange,
  type PatchObserver,
  type Query,
  type RowIdResolverCapability,
} from "@bmesh/core";

import { createHeldRows, type HeldRows } from "./held-rows";

/** What an edit session hears of the adapter. */
export interface PatchTap<TRow> {
  /** Called with each batch before the grid gets it; returns what the grid gets. */
  filter(patches: readonly LivePatch<TRow>[]): readonly LivePatch<TRow>[];
  /**
   * A row request goes out; the returned function gets the rows of its answer, before the grid. None
   * when it failed, or answered with groups.
   */
  reading(): (rows: readonly TRow[]) => void;
}
export interface RequestContext {
  readonly signal?: AbortSignal;
  readonly reason?: FetchReason;
}
type ReadRowIds<TRow> = NonNullable<RowIdResolverCapability<TRow>["getRowIds"]>;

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
  push(patches: readonly LivePatch<TRow>[]): boolean;
  /** @internal The adapter of the grid has live patches of its own. */
  isLive(): boolean;
  /** @internal Reads one row by id, whatever the filter; undefined when the server has none. */
  readRow(rowId: string, getRowId: (row: TRow) => string): Promise<TRow | undefined>;
  /** @internal The saved rows of this grid that stay where they are; undefined when it was not made with `connect`. */
  heldRows(api: GridApi<TRow>): HeldRows<TRow> | undefined;
  /** @internal One session per channel. */
  tap(tap: PatchTap<TRow>): () => void;
}

export const createEditChannel = <TRow>(): EditChannel<TRow> => {
  const wrapped = new WeakMap<object, object>();
  let current:
    | { readonly observer: PatchObserver<TRow>; readonly adapter: Adapter<TRow> }
    | undefined;
  let activeTap: PatchTap<TRow> | undefined;
  const push = (patches: readonly LivePatch<TRow>[]): boolean => {
    if (current === undefined) return false;
    if (patches.length > 0) current.observer.onPatches?.(patches);
    return true;
  };
  const held = createHeldRows<TRow>(push);

  const subscribeTo =
    (adapter: Adapter<TRow>) =>
    (observer: PatchObserver<TRow>): (() => void) => {
      const own = { observer, adapter };
      current = own;
      const off = adapter.subscribe?.({
        onPatches(patches, query) {
          const passed = activeTap === undefined ? patches : activeTap.filter(patches);
          // An empty push has a meaning of its own; one that the session has emptied has none.
          if (passed.length > 0 || patches.length === 0) observer.onPatches?.(passed, query);
        },
        onInvalidate: (reason) => observer.onInvalidate?.(reason),
      });
      return () => {
        off?.();
        if (current === own) current = undefined;
      };
    };

  /** Lets the session hear the rows of an answer; what the grid gets is the adapter's own answer. */
  const heard = (method: (...args: never[]) => Promise<GetRowsResult<TRow>>) => {
    return (...args: never[]): Promise<GetRowsResult<TRow>> => {
      const tell = activeTap?.reading();
      return Promise.resolve(method(...args)).then(
        (result) => {
          // The grid says what is wrong with an answer. Held rows wait for one, so none is an error already.
          if (result?.ok ? result.value == null : !result?.error) {
            tell?.([]);
            return err(gridError("adapter", "Expected { ok, value } or { ok, error }."));
          }
          const rows = result.ok && result.value.kind === "flat" ? result.value.rows : [];
          tell?.(Array.isArray(rows) ? rows.filter(Boolean) : []);
          return result;
        },
        (error: unknown) => {
          tell?.([]);
          throw error;
        },
      );
    };
  };

  type GetRows = (query: Query<TRow>, ctx?: RequestContext) => Promise<GetRowsResult<TRow>>;
  /** What the grid calls in place of these methods of the adapter. */
  const tapped = new Map<PropertyKey, (method: never) => unknown>([
    ["getGroupChildren", heard],
    [
      "getRows",
      (method: GetRows): GetRows => {
        const read = heard(method as never) as unknown as GetRows;
        return (query, ctx) => {
          const { reason, signal } = ctx ?? {};
          const rows = held.running();
          if (rows === undefined || !query || query.groupBy?.length) return read(query, ctx);
          const { range } = query;
          if (reason?.kind !== "aux") {
            const isRename = reason?.kind === "invalidate" && reason.detail === "row id";
            return rows.page(range, signal, () => read(query, ctx), isRename);
          }
          if (reason.op !== "resolve-range" || range.kind !== "offset") return read(query, ctx);
          let whole: GetRowsResponse<TRow> | undefined;
          return rows
            .gap(range, undefined, async (of) => {
              const answer = await read({ ...query, range: of }, ctx);
              if (!answer.ok) return answer;
              whole = answer.value;
              return ok(whole.kind === "flat" ? whole.rows : []);
            })
            .then((answer) =>
              answer.ok && whole?.kind === "flat"
                ? ok({ ...whole, rows: answer.value })
                : answer.ok
                  ? ok(whole!)
                  : answer,
            );
        };
      },
    ],
    [
      "getRowIds",
      (method: ReadRowIds<TRow>): ReadRowIds<TRow> =>
        (request) => {
          const read = (range: OffsetRange) =>
            method({ ...request, range, query: { ...request.query, range } });
          return held.running()?.gap(request.range, (rowId) => rowId, read) ?? method(request);
        },
    ],
  ]);

  return {
    connect<TAdapter extends Adapter<TRow>>(adapter: TAdapter): TAdapter {
      let proxy = wrapped.get(adapter) as TAdapter | undefined;
      if (proxy !== undefined) return proxy;
      const subscribe = subscribeTo(adapter);
      const methods = new Map<PropertyKey, { readonly from: unknown; readonly bound: unknown }>();
      const isOpen = adapter.subscribe !== undefined;
      // A proxy, not a copy: an adapter may be a class instance with private fields and with more
      // methods than the contract names. Not of the adapter itself: a proxy of a frozen object has to
      // give back its own properties as they are.
      proxy = new Proxy(Object.create(adapter) as TAdapter, {
        set: (_, key, value) => Reflect.set(adapter, key, value),
        get(_, key) {
          // The grid connects through it always. While it listens it only asks whether it can miss
          // patches when it stops, and then reads its rows again: not those of this channel.
          if (key === "subscribe") {
            return isOpen || current?.adapter !== adapter ? subscribe : undefined;
          }
          if (key === "over") return held.over;
          const target = adapter;
          const value: unknown = Reflect.get(target, key, target);
          if (typeof value !== "function") return value;
          let method = methods.get(key);
          if (method?.from !== value) {
            const bound: unknown = value.bind(target);
            method = {
              from: value,
              bound: tapped.get(key)?.(bound as never) ?? bound,
            };
            methods.set(key, method);
          }
          return method.bound;
        },
        has: (_, key) => key === "subscribe" || Reflect.has(adapter, key),
      });
      wrapped.set(adapter, proxy).set(proxy, proxy);
      return proxy;
    },
    isConnected: () => current !== undefined,
    push,
    heldRows: held.of,
    isLive: () => current?.adapter.subscribe !== undefined,
    async readRow(rowId, getRowId) {
      if (current === undefined) throw gridError("lifecycle", "The grid is not running.");
      const { adapter } = current;
      const result = await adapter.getRows(
        {
          range:
            adapter.capabilities.pagination === "cursor"
              ? { kind: "cursor", direction: "next", limit: 1 }
              : { kind: "offset", offset: 0, limit: 1 },
          filter: { kind: "id-in", ids: [rowId] },
        },
        { reason: { kind: "aux", op: "resolve-row" } },
      );
      if (!result.ok) throw result.error;
      if (result.value.kind !== "flat") throw gridError("adapter", "Expected rows.");
      const { rows } = result.value;
      const row = rows.find((each) => getRowId(each) === rowId);
      // Rows, but not this one: the adapter does not know the filter, so this says nothing.
      if (row === undefined && rows.length > 0)
        throw gridError("adapter", "Not the row asked for.");
      return row;
    },
    tap(tap) {
      activeTap = tap;
      return () => {
        if (activeTap === tap) activeTap = undefined;
      };
    },
  };
};
