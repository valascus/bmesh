/** The longest piece of work without a break; well below the 50 ms of a long task (§8.13.4). */
const PIECE_MS = 12;

/** The next task: at once, also in a tab in the background, where timers wait for a second. */
const nextTask = (): Promise<void> =>
  new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(0);
  });

/**
 * For a loop over many rows: `if (breath.due()) await breath.take()` lets the page paint and answer input
 * when a piece has taken long enough.
 */
export const createBreath = () => {
  let since = performance.now();
  return {
    due: (): boolean => performance.now() - since > PIECE_MS,
    async take(): Promise<void> {
      await nextTask();
      since = performance.now();
    },
  };
};
export type Breath = ReturnType<typeof createBreath>;
