import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GridApi, GridSnapshot } from "@hbfs-grid/core";
import { printGrid } from "./print-grid";

// happy-dom does not implement window.print, so vi.spyOn(window, "print")
// has nothing to attach to. Install a no-op print function the tests can spy on.
const originalPrint = window.print;

const makeSnapshot = (overrides?: Partial<GridSnapshot<unknown>>): GridSnapshot<unknown> =>
  ({
    rows: [],
    rowsStartIndex: 0,
    rowIdByIndex: [],
    pinnedTop: [],
    pinnedBottom: [],
    viewport: {
      scrollTop: 120,
      scrollLeft: 0,
      containerHeight: 400,
      containerWidth: 800,
      rowHeight: 32,
    },
    columnLayout: { visibleStart: [], visibleMain: [], visibleEnd: [], totalWidth: 0 },
    highlights: new Map(),
    queryState: { kind: "idle" },
    selection: { kind: "explicit", rowIds: new Set() },
    scrollHeight: 6400,
    ...overrides,
  }) as unknown as GridSnapshot<unknown>;

const makeApi = (snapshot: GridSnapshot<unknown>) => {
  const setViewport = vi.fn();
  const focusCell = vi.fn();
  return {
    api: {
      getSnapshot: () => snapshot,
      setViewport,
      focusCell,
    } as unknown as GridApi<unknown>,
    setViewport,
    focusCell,
  };
};

describe("printGrid", () => {
  beforeEach(() => {
    window.print = () => {};
  });
  afterEach(() => {
    vi.restoreAllMocks();
    window.print = originalPrint;
  });

  it("adds the print-mode class, widens the viewport, prints, then restores once", () => {
    const root = document.createElement("div");
    root.className = "hbfs-grid";
    document.body.appendChild(root);
    const snapshot = makeSnapshot();
    const { api, setViewport } = makeApi(snapshot);
    const print = vi.spyOn(window, "print").mockImplementation(() => {});

    const restore = printGrid(api, { root });

    expect(root.classList.contains("hbfs-grid-print-mode")).toBe(true);
    // Widened to cover the full scroll extent so the row pool mounts everything.
    expect(setViewport).toHaveBeenCalledWith(
      expect.objectContaining({ containerHeight: expect.any(Number), scrollTop: 0 }),
    );
    expect(print).toHaveBeenCalledTimes(1);

    // afterprint fires AND the returned restore() is called: restore must be idempotent.
    window.dispatchEvent(new Event("afterprint"));
    restore();

    expect(root.classList.contains("hbfs-grid-print-mode")).toBe(false);
    // Original viewport restored exactly once after the two restore triggers.
    const restoreCalls = setViewport.mock.calls.filter(
      ([arg]) => (arg as { scrollTop?: number }).scrollTop === 120,
    );
    expect(restoreCalls).toHaveLength(1);
    root.remove();
  });

  it("restores the focused cell when one was active before printing", () => {
    const root = document.createElement("div");
    root.className = "hbfs-grid";
    document.body.appendChild(root);
    const snapshot = makeSnapshot({ focusedCell: { rowId: "r1", columnId: "amount" } });
    const { api, focusCell } = makeApi(snapshot);
    vi.spyOn(window, "print").mockImplementation(() => {});

    const restore = printGrid(api, { root });
    // Focus is restored when the print cycle ends (afterprint / explicit restore), not eagerly.
    expect(focusCell).not.toHaveBeenCalled();

    restore();

    expect(focusCell).toHaveBeenCalledTimes(1);
    expect(focusCell).toHaveBeenCalledWith("r1", "amount");
    root.remove();
  });

  it("fully restores exactly once when window.print throws, ignoring a stray afterprint", () => {
    const root = document.createElement("div");
    root.className = "hbfs-grid";
    document.body.appendChild(root);
    const snapshot = makeSnapshot({ focusedCell: { rowId: "r1", columnId: "amount" } });
    const { api, setViewport, focusCell } = makeApi(snapshot);
    vi.spyOn(window, "print").mockImplementation(() => {
      throw new Error("print failed");
    });

    expect(() => printGrid(api, { root })).toThrow("print failed");

    // The finally branch restored eagerly because print could not complete.
    expect(root.classList.contains("hbfs-grid-print-mode")).toBe(false);
    const restoreCalls = setViewport.mock.calls.filter(
      ([arg]) => (arg as { scrollTop?: number }).scrollTop === 120,
    );
    expect(restoreCalls).toHaveLength(1); // viewport restored once
    expect(focusCell).toHaveBeenCalledTimes(1); // focus restored once
    expect(focusCell).toHaveBeenCalledWith("r1", "amount");

    // A stray afterprint after the throw-driven restore must NOT restore a second time
    // (the one-shot listener was removed and the `restored` guard is latched).
    window.dispatchEvent(new Event("afterprint"));
    expect(
      setViewport.mock.calls.filter(([arg]) => (arg as { scrollTop?: number }).scrollTop === 120),
    ).toHaveLength(1);
    expect(focusCell).toHaveBeenCalledTimes(1);
    root.remove();
  });
});
