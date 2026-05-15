export interface Scheduler {
  scheduleFrame(task: () => void): () => void;
  scheduleAfter(delayMs: number, task: () => void): () => void;
  now(): number;
}

export const createDefaultScheduler = (): Scheduler => {
  const requestAnimationFrame =
    globalThis.requestAnimationFrame ||
    ((cb: FrameRequestCallback) => {
      return globalThis.setTimeout(cb, 16) as unknown as number;
    });

  const cancelAnimationFrame =
    globalThis.cancelAnimationFrame ||
    ((id: number) => {
      globalThis.clearTimeout(id);
    });

  const performanceNow = (): number => {
    if (globalThis.performance?.now) {
      return globalThis.performance.now();
    }
    return Date.now();
  };

  return {
    scheduleFrame(task: () => void): () => void {
      let id: number | null = requestAnimationFrame(() => {
        if (id !== null) {
          task();
        }
      });

      return () => {
        if (id !== null) {
          cancelAnimationFrame(id);
          id = null;
        }
      };
    },

    scheduleAfter(delayMs: number, task: () => void): () => void {
      let id: number | null = globalThis.setTimeout(() => {
        if (id !== null) {
          task();
        }
      }, delayMs) as unknown as number;

      return () => {
        if (id !== null) {
          globalThis.clearTimeout(id);
          id = null;
        }
      };
    },

    now(): number {
      return performanceNow();
    },
  };
};
