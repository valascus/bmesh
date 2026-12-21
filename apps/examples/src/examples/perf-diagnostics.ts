import type {
  DevWarning,
  DiagnosticsCounters,
  FetchDiagnostic,
  GridApi,
  LifecycleDiagnostic,
} from "@bmesh/core";

/**
 * `window.__bmeshDiagnostics` (master plan 10.3): the perf specs read each grid's
 * `api.diagnostics` stream (`FetchDiagnostic` and lifecycle events, dev warnings) and its rolling
 * counters from here. Exposed in dev and perf builds only (`import.meta.env.DEV`, or a build in
 * `--mode perf`); a production build never installs the global.
 */
export interface PerfDiagnosticsGrid {
  /** Every diagnostics event since the grid was first seen (bounded, see `MAX_EVENTS`). */
  readonly events: (FetchDiagnostic | LifecycleDiagnostic)[];
  /** Every dev warning since the grid was first seen. */
  readonly warnings: DevWarning[];
  getCounters(): DiagnosticsCounters;
  /** Row/group and aux requests that started but have not ended. */
  inFlight(): number;
}

declare global {
  interface Window {
    __bmeshDiagnostics?: Record<string, PerfDiagnosticsGrid>;
  }
}

const MAX_EVENTS = 20_000;

const enabled = (): boolean => import.meta.env.DEV || import.meta.env.MODE === "perf";

const attached = new WeakMap<GridApi<never>, PerfDiagnosticsGrid>();

/**
 * Subscribes to `api.diagnostics` and publishes the record under `label`. Idempotent per api, so it
 * is safe to call during render (the api is stable for the grid's lifetime and the subscription
 * dies with the api's `destroy()`).
 */
export const exposeDiagnostics = <TRow>(label: string, api: GridApi<TRow>): void => {
  if (!enabled() || typeof window === "undefined") return;
  const key = api as unknown as GridApi<never>;
  let record = attached.get(key);
  if (record === undefined) {
    const events: (FetchDiagnostic | LifecycleDiagnostic)[] = [];
    const warnings: DevWarning[] = [];
    let started = 0;
    let ended = 0;
    api.diagnostics.subscribe((event) => {
      if (events.length < MAX_EVENTS) events.push(event);
      if ("phase" in event) {
        if (event.phase === "start") started += 1;
        else if (event.phase === "end") ended += 1;
      }
    });
    api.diagnostics.subscribeWarnings((warning) => {
      warnings.push(warning);
    });
    record = {
      events,
      warnings,
      getCounters: () => api.diagnostics.getCounters(),
      inFlight: () => started - ended,
    };
    attached.set(key, record);
  }
  (window.__bmeshDiagnostics ??= {})[label] = record;
};
