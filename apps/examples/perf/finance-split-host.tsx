/**
 * Perf page for the master plan §10.1 reference fixture (`perf-finance-split`: two grids, 200k
 * server rows each, 120 ms ± 40 ms seeded latency, 5 custom-renderer columns). The spec
 * `perf/browser/finance-split.perf.spec.ts` drives `window.__perfSplit` and traces it with CDP.
 */
import { createRoot, type Root } from "react-dom/client";
import { PerfFinanceSplitExample } from "../src/examples/perf-finance-split";
import { nextPaint } from "./driver";

const gridRoots = (): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>("[data-perf-grid] [data-bmesh-root]"),
];
const hasRows = (grid: HTMLElement): boolean =>
  grid.querySelector('[role="row"][data-bmesh-row-id] [role="gridcell"]') !== null &&
  (grid.querySelector('[role="row"][data-bmesh-row-id]')?.textContent ?? "") !== "";

let root: Root | undefined;

const api = {
  /** ms from root.render to the paint of the frame where BOTH grids show data rows. */
  async mount(grouped = false): Promise<number> {
    root?.unmount();
    root = undefined;
    await nextPaint();
    const t0 = performance.now();
    root = createRoot(document.getElementById("root")!);
    root.render(<PerfFinanceSplitExample grouped={grouped} />);
    for (;;) {
      const grids = gridRoots();
      if (grids.length === 2 && grids.every(hasRows)) break;
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    return (await nextPaint()) - t0;
  },
  /**
   * PF-GROUP: toggles the left grid's first group of an `aria-level`; its children are cached after
   * the first expand. `scriptMs` ends when the click's commit is done, `paintMs` after the next paint.
   */
  async toggleGroup(level = 1): Promise<{ scriptMs: number; paintMs: number }> {
    const button = gridRoots()[0]!.querySelector<HTMLElement>(
      `[aria-level="${level}"] [data-bmesh-group-toggle]`,
    )!;
    const start = performance.now();
    button.click();
    await new Promise<void>((resolve) => queueMicrotask(() => queueMicrotask(resolve)));
    const scriptMs = performance.now() - start;
    return { scriptMs, paintMs: (await nextPaint()) - start };
  },
  /** PF-EXPANDALL: expand-all on both grids, then the requests it caused. */
  async expandAll() {
    const split = window.__bmeshPerfSplit!;
    const sides = [split.left, split.right];
    const before = sides.map(({ adapter }) => adapter.calls);
    split.inFlight.max = split.inFlight.now;
    const start = performance.now();
    for (const { api: grid } of sides) grid.expandAllGroups();
    const stateMs = performance.now() - start;
    let quiet = 0;
    while (quiet < 30) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      quiet = split.inFlight.now === 0 ? quiet + 1 : 0;
    }
    return {
      stateMs,
      maxInFlight: split.inFlight.max,
      requestsPerGrid: sides.map(({ adapter }, i) => adapter.calls - before[i]!),
      placeholders: sides.map(
        ({ api: grid }) =>
          grid.getSnapshot().rows.filter((row) => row.kind === "placeholder").length,
      ),
    };
  },
  async unmount(): Promise<void> {
    root?.unmount();
    root = undefined;
    await nextPaint();
  },
  /** DOM nodes under each grid root (body + header + footer; no app chrome). */
  domNodesPerGrid(): number[] {
    return gridRoots().map((grid) => grid.querySelectorAll("*").length + 1);
  },
  /** One step per frame on the left grid's body viewport (absolute writes, no layout read). */
  async scrollRun(axis: "x" | "y", steps: number, delta: number): Promise<void> {
    const el = gridRoots()[0]?.querySelector<HTMLElement>(".bmesh-viewport");
    if (!el) throw new Error("no viewport");
    let offset = axis === "y" ? el.scrollTop : el.scrollLeft;
    await nextPaint();
    for (let i = 0; i < steps; i += 1) {
      offset += delta;
      if (axis === "y") el.scrollTop = offset;
      else el.scrollLeft = offset;
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    await nextPaint();
  },
  /** Waits until both grids show rows again (after a scroll into unfetched blocks). */
  async settle(): Promise<void> {
    for (let i = 0; i < 600; i += 1) {
      if (gridRoots().every(hasRows)) break;
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    await nextPaint();
  },
};

(window as unknown as { __perfSplit: typeof api }).__perfSplit = api;
