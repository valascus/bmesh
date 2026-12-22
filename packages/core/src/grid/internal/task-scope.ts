import type { Scheduler } from "../scheduler";
import type { Cancel, TaskScope } from "./seams";

/**
 * A `TaskScope` over the scheduler's frames and timers. Every task it schedules is tracked until
 * it runs or is cancelled, so `cancelAll()` (stop / destroy / adapter swap) drops every pending
 * task of the owning module at once.
 */
export const createTaskScope = (scheduler: Scheduler): TaskScope => {
  const cancels = new Set<Cancel>();
  const track = (schedule: (run: () => void) => Cancel, fn: () => void): Cancel => {
    let raw: Cancel | undefined;
    const cancel: Cancel = () => {
      if (!cancels.delete(cancel)) return;
      raw?.();
    };
    cancels.add(cancel);
    raw = schedule(() => {
      if (!cancels.delete(cancel)) return;
      fn();
    });
    return cancel;
  };
  return {
    frame: (fn) => track((run) => scheduler.scheduleFrame(run), fn),
    after: (ms, fn) => track((run) => scheduler.scheduleAfter(ms, run), fn),
    microtask: (fn) =>
      track((run) => {
        queueMicrotask(run);
        return () => {}; // `track` drops a cancelled run
      }, fn),
    cancelAll() {
      for (const cancel of cancels) cancel();
    },
  };
};
