// FetchReason and diagnostics contracts (master plan §7.4, INV-1, D-3).

import type { FetchPriority } from "../fetch/request-scheduler";
import type { PathKey } from "../group-tree/path-key";

/** The canonical definition lives in `fetch/request-scheduler.ts`; re-exported here. */
export type { FetchPriority };

/** The canonical definition lives in `group-tree/path-key.ts`; re-exported here. */
export type { PathKey };

/** Placeholder until P7: the query facets of the canonical query key (§7.11). */
export type QueryFacet =
  | "filter"
  | "search"
  | "sort"
  | "groupBy"
  | "aggregations"
  | "params"
  | "computedColumns";

/** Exhaustive. A request without a FetchReason cannot be constructed (INV-1). */
export type FetchReason =
  | { readonly kind: "initial" }
  | { readonly kind: "query-changed"; readonly facets: readonly QueryFacet[] }
  | { readonly kind: "window"; readonly direction: "up" | "down" | "jump" }
  | { readonly kind: "group-expand"; readonly pathKey: PathKey }
  | { readonly kind: "group-window"; readonly pathKey: PathKey }
  | { readonly kind: "row-children"; readonly parentId: string }
  | { readonly kind: "refresh"; readonly mode: "revalidate" | "reset"; readonly source: "api" }
  | {
      readonly kind: "invalidate";
      /**
       * `grouped-row-move`: a live patch of a grouped view; `detail` names the field and its part. With
       * `deferredLive()` the detail `newer-list` says that a place on screen has no row in the list of
       * before, and `torn` that the pages of one refresh were of different moments.
       */
      readonly source: "patch-backpressure" | "grouped-row-move" | "adapter" | "row";
      readonly detail?: string;
    }
  | { readonly kind: "stale-revalidate"; readonly cause: "refresh" | "invalidate" }
  | { readonly kind: "apply-pending" }
  | {
      readonly kind: "retry";
      readonly attempt: number;
      readonly of: Exclude<FetchReason, { readonly kind: "retry" }>;
    }
  | { readonly kind: "adapter-swap" }
  | {
      readonly kind: "aux";
      readonly op:
        | "materialise"
        | "resolve-range"
        | "count-selection"
        | "totals"
        | "selection-summary"
        | "matches"
        | "resolve-paths"
        | "resolve-row"
        | "export";
    };

export type FetchReasonKind = FetchReason["kind"];

/** Every `FetchReason` kind, in declaration order. */
export const FETCH_REASON_KINDS: readonly FetchReasonKind[] = [
  "initial",
  "query-changed",
  "window",
  "group-expand",
  "group-window",
  "row-children",
  "refresh",
  "invalidate",
  "stale-revalidate",
  "apply-pending",
  "retry",
  "adapter-swap",
  "aux",
];

export interface FetchDiagnostic {
  readonly requestId: number;
  readonly gridId: string;
  readonly reason: FetchReason;
  readonly queryKey: string;
  readonly scope: PathKey | "root" | `children:${string}`;
  readonly block: number | null;
  readonly priority: FetchPriority;
  readonly phase: "queued" | "start" | "end";
  readonly outcome?: "ok" | "aborted" | "stale-dropped" | "error" | "cancelled";
  readonly durationMs?: number;
}

export type FetchOutcome = NonNullable<FetchDiagnostic["outcome"]>;

export type LifecycleDiagnostic =
  | { readonly kind: "created"; readonly gridId: string; readonly gridKey: string }
  | { readonly kind: "started" | "stopped" | "destroyed"; readonly gridId: string }
  | {
      readonly kind: "adapter-swapped";
      readonly gridId: string;
      /** The `sourceId` of the adapter that goes and of the one that comes, when they have one. */
      readonly from?: string | undefined;
      readonly to?: string | undefined;
    };

export type DevWarning =
  /** A request for (queryKey, scope, block) while that block is in flight at the same epoch, or is
   *  resident, not stale and not errored. Re-fetching after eviction, abort, error or a stale mark
   *  is not a duplicate (counted in refetchAfterEviction instead). */
  | { readonly kind: "duplicate-fetch"; readonly queryKey: string; readonly block: number | null }
  /** A method did nothing because the grid was created without the option it needs. */
  | { readonly kind: "option-missing"; readonly option: string; readonly message: string }
  /** The inserts, deletes and moves of one push are not successive steps (see `Patch`). */
  | { readonly kind: "contradicting-patches"; readonly message: string }
  | { readonly kind: "option-ignored"; readonly option: string } // read-once option changed after creation (§7.6)
  | { readonly kind: "adapter-churn"; readonly swapsPerSecond: number }
  | { readonly kind: "no-op-query-change"; readonly queryKey: string }
  | { readonly kind: "getRowId-changed" }
  | { readonly kind: "missing-accessible-name" };

export interface DiagnosticsCounters {
  readonly byReason: Readonly<Record<FetchReason["kind"], number>>;
  readonly rowAndGroupRequests: number;
  readonly auxRequests: number;
  readonly refetchAfterEviction: number;
  readonly staleDropped: number;
  readonly aborted: number;
  /** Live values that a grouped view does not name: its groups were not read again for them. */
  readonly groupReadsSkipped: number;
}

export interface DiagnosticsApi {
  /** Always on; ≤ 0.1 ms per request (R-NFR-13). */
  subscribe(listener: (e: FetchDiagnostic | LifecycleDiagnostic) => void): () => void;
  /** Dev builds only; a no-op subscription in production. */
  subscribeWarnings(listener: (w: DevWarning) => void): () => void;
  /** Rolling counters for tests and the perf harness. */
  /** Row/group requests and aux requests are counted separately (PF-FETCH-0 gates row/group only);
   *  refetchAfterEviction is reported by the perf harness, never gated. */
  getCounters(): DiagnosticsCounters;
}
