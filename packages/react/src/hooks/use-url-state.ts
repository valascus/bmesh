import { useEffect, useRef } from "react";
import {
  deserializeState,
  serializeState,
  stateEquals,
  type GridApi,
  type GridWarningEvent,
  type StateFieldKey,
} from "@hbfs-grid/core";

// The library tsconfig does not pull in `vite/client`, so augment `import.meta.env`
// locally. Vite (and Vitest) statically replace the literal `import.meta.env.DEV`
// token, so this keeps the DEV-only branch tree-shakeable in production builds.
declare global {
  interface ImportMeta {
    readonly env: { readonly DEV: boolean };
  }
}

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

const readHashParam = (namespace: string): string | undefined => {
  const hash = window.location.hash.replace(/^#/, "");
  const params = new URLSearchParams(hash);
  return params.get(namespace) ?? undefined;
};

const writeHashParam = (namespace: string, value: string): string => {
  const hash = window.location.hash.replace(/^#/, "");
  const params = new URLSearchParams(hash);
  params.set(namespace, value);
  return `#${params.toString()}`;
};

const dropHashParam = (namespace: string): string => {
  const hash = window.location.hash.replace(/^#/, "");
  const params = new URLSearchParams(hash);
  params.delete(namespace);
  const next = params.toString();
  return next ? `#${next}` : "";
};

export const useUrlState = <TRow>(api: GridApi<TRow>, opts?: UseUrlStateOptions): void => {
  const namespace = opts?.namespace ?? "grid";
  const historyMode = opts?.history ?? "replace";
  const debounceMs = opts?.debounceMs ?? 300;
  const includeRef = useRef(opts?.include);
  const excludeRef = useRef(opts?.exclude);
  includeRef.current = opts?.include;
  excludeRef.current = opts?.exclude;

  // Suppress the write that the subscribe-fired callback would otherwise make while
  // we are applying a hash-driven change (no replaceState loop).
  const applyingFromHashRef = useRef(false);
  const lastSerializedRef = useRef<string | undefined>(undefined);
  const sensitiveWarnedRef = useRef(false);
  // Shared across both effects so a hash-driven apply can cancel a pending user-edit write.
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    const serializeOpts = {
      ...(includeRef.current ? { include: includeRef.current } : {}),
      ...(excludeRef.current ? { exclude: excludeRef.current } : {}),
    };

    const write = (): void => {
      const state = api.getState();
      if (import.meta.env.DEV && !sensitiveWarnedRef.current) {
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
              `[hbfs-grid] useUrlState is serializing a filter value for sensitive column(s): ${leaked.join(
                ", ",
              )}. The value is written to the URL without redaction.`,
            );
          }
        }
      }
      const serialized = serializeState(state, serializeOpts);
      if (serialized === lastSerializedRef.current) return;
      lastSerializedRef.current = serialized;
      const nextHash = writeHashParam(namespace, serialized);
      const url = `${window.location.pathname}${window.location.search}${nextHash}`;
      if (historyMode === "push") window.history.pushState(null, "", url);
      else window.history.replaceState(null, "", url);
    };

    const lastApplied = { state: api.getState() };
    const unsubscribe = api.subscribe(() => {
      if (applyingFromHashRef.current) return;
      const next = api.getState();
      if (stateEquals(lastApplied.state, next)) return;
      lastApplied.state = next;
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = setTimeout(write, debounceMs);
    });

    return () => {
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
      unsubscribe();
    };
  }, [api, namespace, historyMode, debounceMs]);

  // Apply the hash on mount and whenever popstate / hashchange fires.
  useEffect(() => {
    const emitWarning = (event: GridWarningEvent): void => api._emitWarning(event);
    const dropBadHash = (): void => {
      window.history.replaceState(
        null,
        "",
        `${window.location.pathname}${window.location.search}${dropHashParam(namespace)}`,
      );
    };
    const applyFromHash = (): void => {
      const raw = readHashParam(namespace);
      if (raw === undefined) return;
      // A hash-driven apply supersedes any pending user-edit write; cancel it so a stale
      // serialization cannot clobber the just-restored state once its debounce fires.
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = undefined;
      }
      const decoded = deserializeState<TRow>(raw);
      if (!decoded.ok) {
        dropBadHash();
        emitWarning({
          kind: "state-url-restore-failed",
          reason: classifyRestoreFailure(decoded.error.message),
          message: decoded.error.message,
        });
        return;
      }
      applyingFromHashRef.current = true;
      let result: ReturnType<typeof api.applyState>;
      try {
        lastSerializedRef.current = raw;
        // Phase 12 (T0.1) overload: partial restore with drop-unknown-presentation-refs.
        result = api.applyState(decoded.value, { partial: true, onUnknownRef: "drop" });
      } finally {
        applyingFromHashRef.current = false;
      }
      if (!result.ok) {
        // Deserialized cleanly but the grid rejected the patch (e.g. an unknown columnFilter
        // ref). Drop the bad hash and surface exactly one warning, mirroring the decode path.
        lastSerializedRef.current = undefined;
        dropBadHash();
        emitWarning({
          kind: "state-url-restore-failed",
          reason: "apply",
          message: result.error.message,
        });
      }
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
