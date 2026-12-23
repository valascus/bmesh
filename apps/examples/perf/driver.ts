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
  /** `deferredLive({ mode })`; without it the grid has no such option (PF-PATCH). */
  live?: "apply";
  /** The server keeps what `streamPatches` changed, so a row that is read again has the new values. */
  keepsPatches?: boolean;
}

/** PF-PATCH: what `patchStream` sent, from the end of its warm-up on. */
export interface PatchStreamRun {
  readonly patches: number;
  readonly frames: number;
  readonly perSecond: number;
  /** Adapter requests in the same time. */
  readonly requests: number;
}
/** `performance.mark` names around the measured part of `patchStream`, for the trace. */
export const STREAM_START_MARK = "bmesh:patches:start";
export const STREAM_END_MARK = "bmesh:patches:end";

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
  /** Rows returned by those requests (latency runs only; PF-VS compares it). */
  rowsFetched?(): number;
  /**
   * True when the scroller's viewport shows real data (no placeholders) for the rows around row
   * `index` (about one viewport of rows starting there).
   */
  realRowsAround?(index: number): boolean;
  /** Data rows (not group rows) in the document that show text. */
  shownDataRows?(): number;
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
    /** Makes a sender of cell patches: rows in the viewport in turn, then the next column. */
    streamPatches: () => (count: number) => void;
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

declare const __PERF_REACT__: "production" | "profiling";

/** `performance.mark` names of the mount measure (phase v2-02 §4: "per grid, visible rows,
 * production build, marks"). The host marks START when it constructs the grid api. */
export const MOUNT_START_MARK = "bmesh:mount:start";
const MOUNT_COMMIT_MARK = "bmesh:mount:first-rows-commit";
const MOUNT_PAINT_MARK = "bmesh:mount:first-rows-paint";

/**
 * Resolves in the task that commits the first data rows (a MutationObserver delivers its records
 * at the end of the committing task), so no frame of polling delay is added.
 */
const firstCommit = (predicate: () => boolean, timeoutMs = 20_000): Promise<void> =>
  new Promise((resolve, reject) => {
    if (predicate()) {
      resolve();
      return;
    }
    const observer = new MutationObserver(() => {
      if (!predicate()) return;
      observer.disconnect();
      clearTimeout(timer);
      resolve();
    });
    const timer = setTimeout(() => {
      observer.disconnect();
      reject(new Error("firstCommit timed out"));
    }, timeoutMs);
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  });

export interface MountDetail {
  /** Mount start (api construction, or render() when the host sets no mark) to first-rows paint. */
  readonly ms: number;
  /** Mount start to the task that committed the first data rows. */
  readonly commitMs: number;
  /** render() call to the start mark (root creation, React scheduling). */
  readonly preStartMs: number;
  /**
   * `root.render` to the first painted rows: the host-neutral clock PF-VS compares (master plan
   * §10.6). Both hosts share it, since another grid has no api-construction mark.
   */
  readonly neutralMs: number;
}

const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? Number.NaN;
};

export const installDriver = (host: PerfHost): void => {
  let lastMount: MountDetail | undefined;
  const api = {
    host: host.name,
    reactBuild: __PERF_REACT__,
    lastMount: () => lastMount,
    resetCommits: () => {
      commits = 0;
    },
    commits: () => commits,
    requests: () => host.requests(),
    rowsFetched: () => host.rowsFetched?.() ?? 0,
    supports: () => Object.keys(host.interactions),

    /**
     * ms from the grid api's construction (the host's `bmesh:mount:start` mark) to the paint of the
     * frame that shows the first data rows, as a `performance.measure` (falls back to render()).
     */
    async mount(options: MountOptions): Promise<number> {
      host.unmount();
      await nextPaint();
      commits = 0;
      for (const name of [MOUNT_START_MARK, MOUNT_COMMIT_MARK, MOUNT_PAINT_MARK, "bmesh:mount"]) {
        performance.clearMarks(name);
        performance.clearMeasures(name);
      }
      const t0 = performance.now();
      host.render(options);
      await firstCommit(() => host.hasRows());
      performance.mark(MOUNT_COMMIT_MARK);
      await nextPaint();
      performance.mark(MOUNT_PAINT_MARK);
      const hasStart = performance.getEntriesByName(MOUNT_START_MARK, "mark").length > 0;
      const start = hasStart
        ? performance.getEntriesByName(MOUNT_START_MARK, "mark")[0]!.startTime
        : t0;
      const measure = performance.measure("bmesh:mount", {
        start,
        end: MOUNT_PAINT_MARK,
      });
      const commitAt = performance.getEntriesByName(MOUNT_COMMIT_MARK, "mark")[0]!.startTime;
      lastMount = {
        ms: measure.duration,
        commitMs: commitAt - start,
        preStartMs: start - t0,
        neutralMs: performance.getEntriesByName(MOUNT_PAINT_MARK, "mark")[0]!.startTime - t0,
      };
      return measure.duration;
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
      // Absolute writes: `el.scrollTop += delta` reads scrollTop, which forces a layout per frame
      // that an app scroll does not have (p2-step0-trace.md, "a harness artifact").
      let offset = axis === "y" ? el.scrollTop : el.scrollLeft;
      for (let i = 0; i < steps; i += 1) {
        offset += delta;
        if (axis === "y") el.scrollTop = offset;
        else el.scrollLeft = offset;
        const now = await new Promise<number>((resolve) => requestAnimationFrame(resolve));
        deltas.push(now - last);
        last = now;
      }
      await nextPaint();
      return deltas;
    },

    /**
     * PF-VS "time to real rows": scrolls to `value` (row `rowIndex`), then returns ms until every visible row shows
     * real data and a frame has painted. Falls back to the first rows when the host cannot tell.
     */
    async scrollToRealRows(value: number, rowIndex: number): Promise<number> {
      const el = host.scroller();
      if (!el) return Number.NaN;
      const t0 = performance.now();
      const ready = (): boolean => {
        // A host that appends pages (a taller scroller later) keeps the user's scroll position.
        if (Math.abs(el.scrollTop - value) > 1) el.scrollTop = value;
        return host.realRowsAround ? host.realRowsAround(rowIndex) : host.hasRows();
      };
      el.scrollTop = value;
      await new Promise((resolve) => requestAnimationFrame(resolve));
      return (await waitFor(ready, 60_000)) - t0;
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
     * Expands and collapses the first group in turn. An expand ends with the paint that shows a
     * window of its rows, a collapse with the paint without them. One pair runs first, unmeasured, so
     * the rows are loaded. Medians of `repeats` each.
     */
    async togglePairs(repeats: number): Promise<{ expandMs: number; collapseMs: number } | null> {
      const { toggleGroup } = host.interactions;
      const shown = host.shownDataRows;
      if (!toggleGroup || !shown) return null;
      const once = async (done: () => boolean): Promise<number> => {
        await nextPaint();
        const start = performance.now();
        toggleGroup();
        return (await waitFor(done)) - start;
      };
      const expands: number[] = [];
      const collapses: number[] = [];
      for (let i = 0; i <= repeats; i += 1) {
        const expandMs = await once(() => shown() >= 20);
        const collapseMs = await once(() => shown() === 0);
        if (i === 0) continue;
        expands.push(expandMs);
        collapses.push(collapseMs);
      }
      return { expandMs: median(expands), collapseMs: median(collapses) };
    },

    /**
     * Median latency (ms) from dispatching an interaction to the next painted frame after the DOM
     * reflects it. `settle` decides "reflects it" (default: next paint).
     */
    /**
     * `none` runs the loop without an action: what the harness itself costs. `prepare: false` goes on
     * from where the last call left the focus.
     */
    async interact(
      name: keyof PerfHost["interactions"] | "none",
      repeats = 5,
      arg?: number,
      prepare = true,
    ): Promise<{ medianMs: number; commitsPerAction: number } | null> {
      const fn = (name === "none" ? () => undefined : host.interactions[name]) as
        | ((value?: number) => void)
        | undefined;
      if (!fn) return null;
      if (name === "focusMove" && prepare) await host.interactions.prepareFocus?.();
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

    /**
     * PF-PATCH: `perSecond` cell patches a second, by the clock, one push per frame. `warmMs` go
     * first (compiled code, and as many running flashes as there will be). Whoever measures reads the
     * trace between the two marks; every frame there has patches to flush.
     */
    async patchStream(
      perSecond: number,
      ms: number,
      warmMs = 1_000,
    ): Promise<PatchStreamRun | null> {
      const send = host.interactions.streamPatches?.();
      if (!send) return null;
      for (const name of [STREAM_START_MARK, STREAM_END_MARK]) performance.clearMarks(name);
      let start = await new Promise<number>((resolve) => requestAnimationFrame(resolve));
      let sent = 0;
      const run = async (duration: number): Promise<PatchStreamRun> => {
        const from = start;
        const requestsBefore = host.requests();
        let frames = 0;
        let now = from;
        sent = 0;
        while (now - from < duration) {
          now = await new Promise<number>((resolve) => requestAnimationFrame(resolve));
          const due = Math.floor(((now - from) * perSecond) / 1_000) - sent;
          if (due > 0) send(due);
          sent += due;
          frames += 1;
        }
        start = now;
        return {
          patches: sent,
          frames,
          perSecond: (sent * 1_000) / (now - from),
          requests: host.requests() - requestsBefore,
        };
      };
      await run(warmMs);
      commits = 0;
      performance.mark(STREAM_START_MARK);
      const result = await run(ms);
      performance.mark(STREAM_END_MARK);
      await nextPaint();
      return result;
    },

    /** Opens the first group, and resolves when a window of its rows shows. */
    async openFirstGroup(): Promise<void> {
      host.interactions.toggleGroup?.();
      await waitFor(() => (host.shownDataRows?.() ?? 0) >= 20);
    },
  };
  (window as unknown as { __perf: typeof api }).__perf = api;
};
