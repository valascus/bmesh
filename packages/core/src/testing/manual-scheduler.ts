import type { Scheduler } from "../grid/scheduler";

export interface ManualScheduler extends Scheduler {
  tick(): void;
  advance(ms: number): void;
  pendingFrameCount(): number;
  pendingTimerCount(): number;
}

interface FrameTask {
  task: () => void;
  cancelled: boolean;
}

interface TimerTask {
  dueAt: number;
  task: () => void;
  cancelled: boolean;
}

export const createManualScheduler = (): ManualScheduler => {
  const frames: FrameTask[] = [];
  const timers: TimerTask[] = [];
  let virtualNow = 0;

  return {
    scheduleFrame(task) {
      const entry: FrameTask = { task, cancelled: false };
      frames.push(entry);
      return () => {
        entry.cancelled = true;
      };
    },
    scheduleAfter(delayMs, task) {
      const entry: TimerTask = { dueAt: virtualNow + delayMs, task, cancelled: false };
      timers.push(entry);
      return () => {
        entry.cancelled = true;
      };
    },
    now() {
      return virtualNow;
    },
    tick() {
      const snapshot = frames.splice(0, frames.length);
      for (const f of snapshot) {
        if (!f.cancelled) f.task();
      }
    },
    advance(ms) {
      virtualNow += ms;
      const due: TimerTask[] = [];
      for (let i = timers.length - 1; i >= 0; i -= 1) {
        const t = timers[i];
        if (!t) continue;
        if (t.dueAt <= virtualNow) {
          due.unshift(t);
          timers.splice(i, 1);
        }
      }
      due.sort((a, b) => a.dueAt - b.dueAt);
      for (const t of due) {
        if (!t.cancelled) t.task();
      }
    },
    pendingFrameCount() {
      return frames.filter((f) => !f.cancelled).length;
    },
    pendingTimerCount() {
      return timers.filter((t) => !t.cancelled).length;
    },
  };
};
