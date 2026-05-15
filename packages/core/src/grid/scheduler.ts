export interface Scheduler {
  scheduleFrame(task: () => void): () => void;
  scheduleAfter(delayMs: number, task: () => void): () => void;
  now(): number;
}

export const createDefaultScheduler = (): Scheduler => ({
  scheduleFrame(task) {
    const hasRaf = typeof globalThis.requestAnimationFrame === "function";
    if (hasRaf) {
      const id = globalThis.requestAnimationFrame(task);
      return () => {
        globalThis.cancelAnimationFrame(id);
      };
    }
    const id = setTimeout(task, 16);
    return () => {
      clearTimeout(id);
    };
  },
  scheduleAfter(delayMs, task) {
    const id = setTimeout(task, delayMs);
    return () => {
      clearTimeout(id);
    };
  },
  now() {
    if (typeof globalThis.performance?.now === "function") {
      return globalThis.performance.now();
    }
    return Date.now();
  },
});
