import { StrictMode, useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { BMesh, useGridApi } from "@bmesh/react";
import "./styles";
import { columns, getRowId, makeAdapter, sampleRows, type Row, confirmInPage } from "./fixtures";
import { ExampleShell } from "./example-shell";

/**
 * `perf-memory`: the PF-LEAK / T-LC-06 fixture (master plan 10.2). `window.__bmeshPerfMemory.cycle(n)`
 * mounts and unmounts a `<BMesh>` grid `n` times under `<StrictMode>`, each time in its own React
 * root, waiting for the grid's layout effect and its deferred (microtask) destroy to run. The spec
 * reads the heap, the JS event listener count and the live-timer count around a call.
 * `liveTimers()` counts `setTimeout`/`setInterval` timers created since `trackTimers()` that have
 * neither fired (timeouts), nor been cleared.
 */

export interface PerfMemoryHandle {
  cycle(count: number): Promise<void>;
  trackTimers(): void;
  liveTimers(): number;
}

declare global {
  interface Window {
    __bmeshPerfMemory?: PerfMemoryHandle;
  }
}

const MemoryGrid = () => {
  const [adapter] = useState(() => makeAdapter({ rows: sampleRows, columns }));
  const api = useGridApi<Row>({ adapter, getRowId });
  return (
    <div style={{ height: 320, display: "flex" }}>
      <BMesh requestConfirm={confirmInPage} api={api} aria-label="Memory grid" />
    </div>
  );
};

const nextFrame = (): Promise<void> =>
  new Promise((resolve) => requestAnimationFrame(() => resolve()));

const cycleOnce = async (host: HTMLElement): Promise<void> => {
  const container = document.createElement("div");
  host.append(container);
  const root = createRoot(container);
  flushSync(() => {
    root.render(
      <StrictMode>
        <MemoryGrid />
      </StrictMode>,
    );
  });
  await nextFrame();
  flushSync(() => root.unmount());
  // useGridApi defers destroy() by a microtask; let it and the first frame after unmount run.
  await Promise.resolve();
  await Promise.resolve();
  container.remove();
};

const installTimerTracking = (): { live: () => number } => {
  const live = new Set<unknown>();
  const origSetTimeout = window.setTimeout.bind(window);
  const origSetInterval = window.setInterval.bind(window);
  const origClearTimeout = window.clearTimeout.bind(window);
  const origClearInterval = window.clearInterval.bind(window);
  window.setTimeout = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) => {
    let id: number = 0;
    const wrapped =
      typeof handler === "function"
        ? (...a: unknown[]) => {
            live.delete(id);
            return (handler as (...x: unknown[]) => unknown)(...a);
          }
        : handler;
    id = origSetTimeout(wrapped, timeout, ...args);
    live.add(id);
    return id;
  }) as typeof window.setTimeout;
  window.setInterval = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) => {
    const id = origSetInterval(handler, timeout, ...args);
    live.add(id);
    return id;
  }) as typeof window.setInterval;
  window.clearTimeout = ((id?: number) => {
    live.delete(id);
    origClearTimeout(id);
  }) as typeof window.clearTimeout;
  window.clearInterval = ((id?: number) => {
    live.delete(id);
    origClearInterval(id);
  }) as typeof window.clearInterval;
  return { live: () => live.size };
};

export const PerfMemoryExample = () => {
  const [status, setStatus] = useState("idle");
  const [host, setHost] = useState<HTMLDivElement | null>(null);

  // Once per host, not per render: `cycle` sets state, and a new handle would lose the tracker.
  useEffect(() => {
    if (!host) return;
    let tracker: { live: () => number } | undefined;
    window.__bmeshPerfMemory = {
      async cycle(count) {
        setStatus(`running ${count}`);
        for (let i = 0; i < count; i += 1) await cycleOnce(host);
        setStatus(`done ${count}`);
      },
      trackTimers() {
        if (tracker === undefined) tracker = installTimerTracking();
      },
      liveTimers: () => tracker?.live() ?? 0,
    };
  }, [host]);

  return (
    <ExampleShell title="Perf: mount/unmount memory">
      <p data-perf-memory-status>{status}</p>
      <div ref={setHost} data-perf-memory-host />
    </ExampleShell>
  );
};
