/**
 * In-page measurement driver shared by the bmesh and other-grid perf hosts.
 *
 * Each host implements `PerfHost` (mount a grid over the shared synthetic data, expose its DOM and
 * a few interactions). The driver turns that into numbers: time to first painted rows, interaction
 * latency to the next paint, React commits (a <Profiler> around the grid; the page is built with
 * `react-dom/profiling`), scripted scroll runs the Playwright side traces with CDP.
 */

export interface MountOptions {
  rows: number;
  grouped?: { groups: number; rowsPerGroup: number };
  /** Fake network latency per request (ms). 0 = resolved promise. */
  latencyMs?: number;
}

export interface PerfHost {
  readonly name: "bmesh" | "other-grid";
  /** Renders the grid. Resolves once React has been asked to render (not painted). */
  render(options: MountOptions): void;
  unmount(): void;
  scroller(): HTMLElement | null;
  /** True once data rows with text are in the DOM. */
  hasRows(): boolean;
  firstRowKey(): string | null;
  /** Adapter/source requests so far. */
  requests(): number;
  /** Interactions; `undefined` = the grid has no such feature. */
  readonly interactions: Partial<{
    prepareFocus: () => void | Promise<void>;
    focusMove: () => void;
    toggleRowSelection: () => void;
    selectAll: () => void;
    toggleGroup: () => void;
    resizeColumn: (step: number) => void;
    sortChange: () => void;
    filterChange: () => void;
    patchCells: (count: number) => void;
  }>;
}

let commits = 0;
export const onProfilerRender = (): void => {
  commits += 1;
};

/** Resolves after the next frame has been rendered (rAF → task after paint). */
export const nextPaint = (): Promise<number> =>
  new Promise((resolve) => {
    requestAnimationFrame(() => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => resolve(performance.now());
      channel.port2.postMessage(0);
    });
  });

const waitFor = async (predicate: () => boolean, timeoutMs = 20_000): Promise<number> => {
  const start = performance.now();
  for (;;) {
    if (predicate()) return nextPaint();
    if (performance.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((resolve) => requestAnimationFrame(resolve));
  }
};

const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? Number.NaN;
};

export const installDriver = (host: PerfHost): void => {
  const api = {
    host: host.name,
    resetCommits: () => {
      commits = 0;
    },
    commits: () => commits,
    requests: () => host.requests(),
    supports: () => Object.keys(host.interactions),

    /** ms from render() to the frame that shows the first data rows. */
    async mount(options: MountOptions): Promise<number> {
      host.unmount();
      await nextPaint();
      commits = 0;
      const t0 = performance.now();
      host.render(options);
      const painted = await waitFor(() => host.hasRows());
      return painted - t0;
    },

    async unmount(): Promise<void> {
      host.unmount();
      await nextPaint();
    },

    /** Scripted scroll: one step per frame. Returns rAF deltas; the spec traces it with CDP. */
    async scrollRun(axis: "y" | "x", steps: number, delta: number): Promise<number[]> {
      const el = host.scroller();
      if (!el) throw new Error("no scroller");
      const deltas: number[] = [];
      let last = await nextPaint();
      for (let i = 0; i < steps; i += 1) {
        if (axis === "y") el.scrollTop += delta;
        else el.scrollLeft += delta;
        const now = await new Promise<number>((resolve) => requestAnimationFrame(resolve));
        deltas.push(now - last);
        last = now;
      }
      await nextPaint();
      return deltas;
    },

    async scrollTo(axis: "y" | "x", value: number): Promise<void> {
      const el = host.scroller();
      if (!el) return;
      if (axis === "y") el.scrollTop = value;
      else el.scrollLeft = value;
      await nextPaint();
      await nextPaint();
    },

    /**
     * Median latency (ms) from dispatching an interaction to the next painted frame after the DOM
     * reflects it. `settle` decides "reflects it" (default: next paint).
     */
    async interact(
      name: keyof PerfHost["interactions"],
      repeats = 5,
      arg?: number,
    ): Promise<{ medianMs: number; commitsPerAction: number } | null> {
      const fn = host.interactions[name] as ((value?: number) => void) | undefined;
      if (!fn) return null;
      if (name === "focusMove") await host.interactions.prepareFocus?.();
      const samples: number[] = [];
      commits = 0;
      for (let i = 0; i < repeats; i += 1) {
        await nextPaint();
        const before = host.firstRowKey();
        const t0 = performance.now();
        fn(arg ?? i);
        let t1: number;
        if (name === "sortChange" || name === "filterChange") {
          t1 = await waitFor(() => host.firstRowKey() !== before);
        } else {
          t1 = await nextPaint();
        }
        samples.push(t1 - t0);
      }
      return { medianMs: median(samples), commitsPerAction: commits / repeats };
    },

    /** Dispatches `batches` bursts of `perBatch` cell patches, one per frame; returns ms/burst. */
    async patchThroughput(perBatch: number, batches: number): Promise<number | null> {
      const fn = host.interactions.patchCells;
      if (!fn) return null;
      const t0 = performance.now();
      for (let i = 0; i < batches; i += 1) {
        fn(perBatch);
        await nextPaint();
      }
      return (performance.now() - t0) / batches;
    },
  };
  (window as unknown as { __perf: typeof api }).__perf = api;
};
