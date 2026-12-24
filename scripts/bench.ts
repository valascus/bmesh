import { test } from "vitest";

/** One measurement of a `*.bench.ts` file, as a test of its own: `bun run bench` fails when it throws. */
export const bench = (name: string, run: () => unknown): void => {
  test(name, { timeout: 60_000 }, async ({ bench: measure }) => {
    await measure(name, run as () => void).run();
  });
};
