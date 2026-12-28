import type { Adapter } from "../adapter/adapter";
import { err, gridError, type AdapterResult, type GridError } from "../adapter/errors";
import type { ColumnOverlay } from "../grid/column-overlay";

/**
 * Grid lifecycle status (master plan §7.6, INV-2).
 *
 * - `created`: constructed, side-effect free. State getters/setters work; nothing is fetched.
 * - `running`: started. Requests, live subscription and timers are allowed.
 * - `stopped`: like `created`, but after a `start()`. State and cache are kept.
 * - `destroyed`: terminal. Every api method returns `err({ kind: "lifecycle" })`; nothing throws.
 */
export type GridLifecycleStatus = "created" | "running" | "stopped" | "destroyed";

/** Core lifecycle surface of `GridApi` (master plan §7.6 `LifecycleApi`). */
export interface LifecycleApi<TRow> {
  /** created | stopped → running. Idempotent; re-entrant calls are no-ops. */
  start(): AdapterResult<void>;
  /** running → stopped. Aborts in-flight requests and detaches the live subscription; keeps state and cache. */
  stop(): AdapterResult<void>;
  /** Any → destroyed. Idempotent; never throws. */
  destroy(): void;
  /**
   * In-place adapter swap (D-4): aborts in flight, clears cache and selection, keeps column/view
   * state and expansion, scrolls to the top and issues one fetch (when running). Columns are
   * re-normalised against the new schema; an incompatible schema returns `validation`.
   *
   * `columns`: overlays that take the place of the present ones in the same step, for a schema that those
   * do not fit. What is refused changes neither.
   */
  setAdapter(adapter: Adapter<TRow>, columns?: readonly ColumnOverlay<TRow>[]): AdapterResult<void>;
  readonly status: GridLifecycleStatus;
}

/** Pure status machine. Transitions update `status` before returning, so callers that run side
 * effects afterwards are safe against re-entrant `start()`/`stop()` calls from those effects. */
export interface LifecycleMachine {
  readonly status: GridLifecycleStatus;
  /** created | stopped → running. Returns true only when the transition happened. */
  start(): boolean;
  /** running → stopped. Returns true only when the transition happened. */
  stop(): boolean;
  /** created | running | stopped → destroyed. Returns true only when the transition happened. */
  destroy(): boolean;
  isRunning(): boolean;
  isDestroyed(): boolean;
}

export const createLifecycleMachine = (): LifecycleMachine => {
  let status: GridLifecycleStatus = "created";
  return {
    get status() {
      return status;
    },
    start() {
      if (status !== "created" && status !== "stopped") return false;
      status = "running";
      return true;
    },
    stop() {
      if (status !== "running") return false;
      status = "stopped";
      return true;
    },
    destroy() {
      if (status === "destroyed") return false;
      status = "destroyed";
      return true;
    },
    isRunning() {
      return status === "running";
    },
    isDestroyed() {
      return status === "destroyed";
    },
  };
};

export const lifecycleError = (status: GridLifecycleStatus, operation?: string): GridError => {
  const subject = operation !== undefined ? `${operation}: ` : "";
  if (status === "destroyed") return gridError("lifecycle", `${subject}Grid has been destroyed.`);
  return gridError(
    "lifecycle",
    `${subject}Grid is not running (status "${status}"). Call start().`,
  );
};

export const lifecycleErr = <T = void>(
  status: GridLifecycleStatus,
  operation?: string,
): AdapterResult<T> => err(lifecycleError(status, operation));
