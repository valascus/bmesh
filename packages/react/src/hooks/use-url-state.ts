import { useEffect, useRef } from "react";
import {
  DEFAULT_STATE_PROJECTION,
  deserializeState,
  serializeState,
  stateEquals,
  type AdapterResult,
  type ClearableGridStatePatch,
  type GridApi,
  type GridState,
  type GridWarningEvent,
  type StateFieldKey,
} from "@bmesh/core";
import { internalOf } from "../internal-api";

type RestoreReason = Extract<GridWarningEvent, { kind: "state-url-restore-failed" }>["reason"];

const classifyRestoreFailure = (message: string): RestoreReason => {
  if (message.includes("maximum length")) return "oversize";
  if (message.includes("unknown version")) return "version";
  if (message.includes("base64url")) return "decode";
  if (message.includes("JSON")) return "parse";
  return "apply";
};

export interface UseUrlStateOptions {
  /** Per-grid hash namespace so two grids on a page don't collide. Default "grid". */
  namespace?: string;
  /** "replace" (default) writes history.replaceState; "push" writes pushState. */
  history?: "replace" | "push";
  /** Debounce window for writes, in ms. Default 300. */
  debounceMs?: number;
  /** Field projection forwarded to serializeState. */
  include?: readonly StateFieldKey[];
  exclude?: readonly StateFieldKey[];
}

const collectFilterFieldIds = (expr: unknown, out: Set<string>): void => {
  if (expr === null || typeof expr !== "object") return;
  const node = expr as {
    kind?: string;
    predicate?: { field?: string };
    child?: unknown;
    children?: unknown[];
  };
  if (node.kind === "predicate" && node.predicate?.field) {
    out.add(node.predicate.field);
    return;
  }
  if (node.kind === "not") collectFilterFieldIds(node.child, out);
  else if (Array.isArray(node.children)) {
    for (const child of node.children) collectFilterFieldIds(child, out);
  }
};

/**
 * The hash as what stands around its `name=value` entries, and the entries as they are written. A router
 * that keeps the page in the hash (`#/items?tab=1`) has them behind its "?".
 */
const readHash = (): { before: string; entries: string[]; after: string } => {
  const hash = window.location.hash.replace(/^#/, "");
  const routed = /^(!?\/[^?#]*)(?:\?([^#]*))?(#.*)?$/.exec(hash);
  const query = routed ? (routed[2] ?? "") : hash;
  return {
    before: routed ? `${routed[1]}?` : "",
    entries: query.split("&").filter((entry) => entry !== ""),
    after: routed?.[3] ?? "",
  };
};

const valueIn = (entry: string, namespace: string): string | undefined =>
  new URLSearchParams(entry).get(namespace) ?? undefined;

const readHashParam = (namespace: string): string | undefined => {
  for (const entry of readHash().entries) {
    const value = valueIn(entry, namespace);
    if (value !== undefined) return value;
  }
  return undefined;
};

/** The URL with this entry, or without one. Everything else of the hash stays as it is written. */
const urlWith = (namespace: string, value: string | undefined): string => {
  const { before, entries, after } = readHash();
  const own = value === undefined ? [] : [new URLSearchParams([[namespace, value]]).toString()];
  const at = entries.findIndex((entry) => valueIn(entry, namespace) !== undefined);
  const others = entries.filter((entry) => valueIn(entry, namespace) === undefined);
  others.splice(at < 0 ? others.length : at, 0, ...own);
  const hash = `${others.length > 0 ? before : before.slice(0, -1)}${others.join("&")}${after}`;
  return `${window.location.pathname}${window.location.search}${hash && `#${hash}`}`;
};

/**
 * What the URL says, as a patch of every part that the hook writes: a part that it does not name is
 * empty. Parts that the hook does not write stay, unless the entry has them.
 */
const wholePatch = <TRow>(
  said: ClearableGridStatePatch<TRow>,
  include: readonly StateFieldKey[] = DEFAULT_STATE_PROJECTION,
  exclude: readonly StateFieldKey[] = [],
): ClearableGridStatePatch<TRow> => ({
  ...Object.fromEntries(
    include.filter((key) => !exclude.includes(key)).map((key) => [key, undefined]),
  ),
  ...said,
});

/** The page: its path, and that of a router in the hash. */
const pageOf = (): string => `${window.location.pathname}#${readHash().before}`;

/** What the hook knows of one grid and its entry. */
interface UrlSync<TRow> {
  readonly api: GridApi<TRow>;
  readonly namespace: string;
  /** Where the grid was mounted. A URL of another page without the entry says nothing about the grid. */
  readonly page: string;
  /** Before anything of the URL was applied: what a URL without the entry says. */
  readonly start: GridState<TRow>;
  /** The state that the URL is up to date with. */
  state: GridState<TRow>;
  /** The entry as it was read or written last; `undefined`: the URL has none. */
  entry: string | undefined;
}

/**
 * In development, once: a filter on a column marked `sensitive` goes into the URL. No hook: the React
 * Compiler takes no `try` in one.
 */
const warnOfSensitive = <TRow>(
  api: GridApi<TRow>,
  state: GridState<TRow>,
  sensitiveWarnedRef: { current: boolean },
): void => {
  try {
    if (process.env.NODE_ENV !== "production" && !sensitiveWarnedRef.current) {
      const sensitiveIds = new Set(
        api
          .getNormalizedColumns()
          .filter((c) => c.kind === "schema" && c.column.sensitive === true)
          .map((c) => c.id),
      );
      if (sensitiveIds.size > 0) {
        const referenced = new Set<string>();
        collectFilterFieldIds(state.filter, referenced);
        for (const columnId of Object.keys(state.columnFilters ?? {})) {
          referenced.add(columnId);
        }
        const leaked = [...referenced].filter((id) => sensitiveIds.has(id));
        if (leaked.length > 0) {
          sensitiveWarnedRef.current = true;
          // eslint-disable-next-line no-console
          console.warn(
            `[bmesh] useUrlState is serializing a filter value for sensitive column(s): ${leaked.join(
              ", ",
            )}. The value is written to the URL without redaction.`,
          );
        }
      }
    }
  } catch {
    // Neither a bundler nor Node: nothing to say.
  }
};

/** Runs `apply` with the flag up. Outside the hook: the React Compiler cannot read `try/finally`. */
const whileFlagged = <T>(flag: { current: boolean }, apply: () => T): T => {
  flag.current = true;
  try {
    return apply();
  } finally {
    flag.current = false;
  }
};

export const useUrlState = <TRow>(api: GridApi<TRow>, opts?: UseUrlStateOptions): void => {
  const namespace = opts?.namespace ?? "grid";
  const historyMode = opts?.history ?? "replace";
  const debounceMs = opts?.debounceMs ?? 300;
  const includeRef = useRef(opts?.include);
  const excludeRef = useRef(opts?.exclude);
  // On commit, not in render; before the effects below, which read them.
  useEffect(() => {
    includeRef.current = opts?.include;
    excludeRef.current = opts?.exclude;
  });

  // Suppress the write that the subscribe-fired callback would otherwise make while
  // we are applying a hash-driven change (no replaceState loop).
  const applyingFromHashRef = useRef(false);
  const syncRef = useRef<UrlSync<TRow> | undefined>(undefined);
  const sensitiveWarnedRef = useRef(false);
  // Shared across both effects so a hash-driven apply can cancel a pending user-edit write.
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    // Once for a grid and a name: StrictMode runs this again, with the entry applied already.
    if (syncRef.current?.api !== api || syncRef.current.namespace !== namespace) {
      const start = api.getState();
      const page = pageOf();
      syncRef.current = { api, namespace, page, start, state: start, entry: undefined };
    }
    const sync = syncRef.current;
    const write = (page: string): void => {
      // The change was made on a page that the user left meanwhile.
      if (page !== pageOf()) return;
      const state = api.getState();
      warnOfSensitive(api, state, sensitiveWarnedRef);
      const serialized = serializeState(state, {
        ...(includeRef.current ? { include: includeRef.current } : {}),
        ...(excludeRef.current ? { exclude: excludeRef.current } : {}),
      });
      sync.entry = serialized;
      // Read from the URL: a router may have taken the entry away without an event.
      if (serialized === readHashParam(namespace)) return;
      // A router keeps data of its own in `history.state`.
      window.history[historyMode === "push" ? "pushState" : "replaceState"](
        window.history.state,
        "",
        urlWith(namespace, serialized),
      );
    };

    const unsubscribe = api.subscribe(() => {
      if (applyingFromHashRef.current) return;
      const next = api.getState();
      if (stateEquals(sync.state, next)) return;
      sync.state = next;
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = setTimeout(write, debounceMs, pageOf());
    });

    return () => {
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
      unsubscribe();
    };
  }, [api, namespace, historyMode, debounceMs]);

  // Apply the hash on mount and whenever popstate / hashchange fires.
  useEffect(() => {
    const sync = syncRef.current;
    if (sync === undefined) return undefined;
    const apply = (said: ClearableGridStatePatch<TRow>): AdapterResult<void> => {
      const result = whileFlagged(applyingFromHashRef, () =>
        api.applyState(wholePatch(said, includeRef.current, excludeRef.current), {
          partial: true,
          onUnknownRef: "drop",
        }),
      );
      // The URL said this: nothing is to be written, or Forward would be lost.
      sync.state = api.getState();
      return result;
    };
    const applyStart = (): void => {
      if (pageOf() !== sync.page || stateEquals(api.getState(), sync.start)) return;
      const { version: _version, ...start } = sync.start;
      const said = Object.entries(start).filter(
        ([key]) =>
          (includeRef.current ?? DEFAULT_STATE_PROJECTION).includes(key as StateFieldKey) &&
          !excludeRef.current?.includes(key as StateFieldKey),
      );
      apply(Object.fromEntries(said));
    };
    const refuse = (reason: RestoreReason, message: string): void => {
      sync.entry = undefined;
      window.history.replaceState(window.history.state, "", urlWith(namespace, undefined));
      applyStart();
      internalOf(api)._emitWarning({ kind: "state-url-restore-failed", reason, message });
    };
    const applyFromHash = (): void => {
      const raw = readHashParam(namespace);
      // Something else of the URL changed. A change that waits to be written keeps waiting.
      if (raw === sync.entry) return;
      if (raw === undefined && pageOf() !== sync.page) return;
      // A hash-driven apply supersedes any pending user-edit write; cancel it so a stale
      // serialization cannot clobber the just-restored state once its debounce fires.
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = undefined;
      }
      sync.entry = raw;
      if (raw === undefined) {
        applyStart();
        return;
      }
      const decoded = deserializeState<TRow>(raw);
      if (!decoded.ok) {
        refuse(classifyRestoreFailure(decoded.error.message), decoded.error.message);
        return;
      }
      // Deserialized cleanly, but the grid can reject it (e.g. an unknown columnFilter ref).
      const result = apply(decoded.value);
      if (!result.ok) refuse("apply", result.error.message);
    };

    applyFromHash();
    window.addEventListener("popstate", applyFromHash);
    window.addEventListener("hashchange", applyFromHash);
    return () => {
      window.removeEventListener("popstate", applyFromHash);
      window.removeEventListener("hashchange", applyFromHash);
    };
  }, [api, namespace]);
};
