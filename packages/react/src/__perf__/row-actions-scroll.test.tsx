// @vitest-environment happy-dom
/** INV-9 for the row actions that say why: 50 rows of 5 actions cost no commit more than the default buttons. */
import { readTally, resetTally } from "./test-profiler";
import { act, cleanup, render } from "@testing-library/react";
import type { GridApi, RowAction } from "@bmesh/core";
import { createSyntheticAdapter, perfGetRowId, type PerfRow } from "@bmesh/core/testing";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BMesh } from "../components/bmesh";
import { renderRowActions } from "../components/render-row-actions";
import { useGridApi } from "../hooks/use-grid-api";
import { unlessRowLocked } from "../interactions/row-lock";

const FRAME_MS = 16;
const FRAMES = 30;
const ROW_HEIGHT = 32;

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"],
  });
  for (const [name, size] of [
    ["clientHeight", 50 * ROW_HEIGHT],
    ["clientWidth", 1440],
  ] as const) {
    vi.spyOn(HTMLElement.prototype, name, "get").mockImplementation(function (this: HTMLElement) {
      return this.classList.contains("bmesh-viewport") ? size : 0;
    });
  }
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const frame = (): Promise<void> =>
  act(async () => {
    vi.advanceTimersByTime(FRAME_MS);
    await new Promise<void>((resolve) => void setImmediate(resolve));
  });

const actions: readonly RowAction<PerfRow>[] = Array.from({ length: 5 }, (_, i) => {
  const action = { id: `a${i}`, label: `Act ${i}`, scope: "row" as const, onClick: () => {} };
  return i === 0 ? action : unlessRowLocked<PerfRow>(action, "This row is closed");
});

/** The commits of each frame of a scroll by one row at a time, over rows that are loaded. */
const scroll = async (isWithReasons: boolean) => {
  const adapter = createSyntheticAdapter({ rowCount: 1_000 });
  const columns = [
    {
      id: "actions",
      type: "actions" as const,
      pinned: "end" as const,
      actions,
      ...(isWithReasons ? { renderCell: renderRowActions } : {}),
    },
  ];
  const isRowLocked = vi.fn((row: PerfRow) => perfGetRowId(row).endsWith("1"));
  let api!: GridApi<PerfRow>;
  const App = () => {
    api = useGridApi<PerfRow>({
      adapter,
      getRowId: perfGetRowId,
      columns,
      rowHeight: ROW_HEIGHT,
      interaction: { isRowLocked },
    });
    return <BMesh api={api} aria-label="Rows" actionsDisplayMax={5} />;
  };
  render(<App />);
  const viewport = document.querySelector<HTMLElement>(".bmesh-viewport")!;
  const to = async (row: number): Promise<number> => {
    resetTally();
    viewport.scrollTop = row * ROW_HEIGHT;
    viewport.dispatchEvent(new Event("scroll"));
    await frame();
    return readTally().commits;
  };
  // Loads what the measured part passes, and lets it settle.
  for (const row of [0, 50, 100, 0]) {
    await to(row);
    for (let i = 0; i < 30; i++) await frame();
  }
  const requests = adapter.calls;
  isRowLocked.mockClear();
  const commits: number[] = [];
  for (let row = 1; row <= FRAMES; row++) commits.push(await to(row));
  const drawn = document.querySelectorAll(".bmesh-action-button").length;
  const result = {
    commits,
    drawn,
    asked: isRowLocked.mock.calls.length,
    requests: adapter.calls - requests,
  };
  cleanup();
  return result;
};

it("PF-COMMITS a scroll over 50 rows of 5 actions that say why: at most one commit for a frame", async () => {
  const plain = await scroll(false);
  const withReasons = await scroll(true);
  expect(withReasons.drawn).toBeGreaterThanOrEqual(50 * 5);
  expect(Math.max(...withReasons.commits)).toBe(1);
  expect(withReasons.commits).toEqual(plain.commits);
  expect(withReasons.requests).toBe(0);
  // Only a row that comes in is asked: at most one for a frame, a few times for each of 4 actions.
  expect(withReasons.asked).toBeLessThanOrEqual(FRAMES * 4 * 4);
});
