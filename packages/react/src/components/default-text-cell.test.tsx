import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GridApi, LastChange } from "@hbfs-grid/core";
import { createStyleComposer } from "../rendering/style-composer";
import { DefaultTextCell } from "./default-text-cell";

interface Row {
  id: string;
  amount: number | null;
}

afterEach(() => cleanup());

const makeApi = (getFormattedCellValue: () => string, listeners: Array<() => void>): GridApi<Row> =>
  ({
    getFormattedCellValue,
    getLastChange: () => undefined,
    subscribeCell: (_rowId: string, _columnId: string, listener: () => void) => {
      listeners.push(listener);
      return () => {};
    },
    subscribeRow: (_rowId: string, listener: () => void) => {
      listeners.push(listener);
      return () => {};
    },
    focusCell: () => ({ ok: true, value: undefined }),
  }) as never;

const defaultCellProps = {
  columnType: "number",
  ariaSelected: false,
  ariaCurrent: false,
  className: "hbfs-grid-cell",
  dataFocused: false,
  interactions: {},
};

describe("<DefaultTextCell>", () => {
  it("does not perform a redundant formatted-value read on mount", () => {
    const listeners: Array<() => void> = [];
    const getFormattedCellValue = vi.fn(() => "10");
    const api = makeApi(getFormattedCellValue, listeners);

    render(
      <DefaultTextCell
        api={api}
        rowId="r1"
        columnId="amount"
        crossField={false}
        ariaColIndex={1}
        {...defaultCellProps}
      />,
    );

    expect(screen.getByRole("gridcell").textContent).toBe("10");
    expect(getFormattedCellValue).toHaveBeenCalledTimes(1);
  });

  it("owns an explicit text node so empty cells can update later", () => {
    const listeners: Array<() => void> = [];
    let formatted = "";
    const api = makeApi(() => formatted, listeners);

    render(
      <DefaultTextCell
        api={api}
        rowId="r1"
        columnId="amount"
        crossField={false}
        ariaColIndex={1}
        {...defaultCellProps}
      />,
    );
    const cell = screen.getByRole("gridcell");

    expect(cell.firstChild?.nodeType).toBe(Node.TEXT_NODE);
    expect(cell.textContent).toBe("");

    formatted = "loaded";
    act(() => {
      listeners[0]?.();
    });

    expect(cell.textContent).toBe("loaded");
  });

  it("invokes the composerRef with the mounted element", () => {
    let received: HTMLElement | null = null;
    render(
      <DefaultTextCell
        api={makeApi(() => "10", [])}
        rowId="r1"
        columnId="amount"
        crossField={false}
        ariaColIndex={2}
        {...defaultCellProps}
        composerRef={(el) => {
          received = el;
        }}
      />,
    );
    expect(received).not.toBeNull();
  });
});

describe("<DefaultTextCell> flash", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  // Wire a real Phase-10/T0.4 composer over the rendered box so the flash attribute is written
  // through the same `data-hbfs-grid-cell-flash` path the production cell uses.
  const makeFlashApi = (
    listeners: Array<() => void>,
    getLastChange: (rowId: string) => LastChange | undefined,
  ): GridApi<Row> =>
    ({
      getFormattedCellValue: () => "42",
      getLastChange: (rowId: string) => getLastChange(rowId),
      subscribeCell: (_rowId: string, _columnId: string, listener: () => void) => {
        listeners.push(listener);
        return () => {};
      },
      subscribeRow: (_rowId: string, listener: () => void) => {
        listeners.push(listener);
        return () => {};
      },
      focusCell: () => ({ ok: true, value: undefined }),
    }) as never;

  const renderWithComposer = (api: GridApi<Row>, rowId: string) => {
    // Mirror production: the T0.4 composer is created once for the box and persists across
    // rowId changes (the row pool recycles the DOM node without remounting), so the same
    // composer instance backs flash/clearFlash on every render.
    let composer: ReturnType<typeof createStyleComposer> | undefined;
    const composerRef = (el: HTMLElement | null) => {
      if (el === null) {
        composer = undefined;
      } else if (composer === undefined) {
        composer = createStyleComposer(el);
      }
    };
    const flash = (direction: "up" | "down" | "neutral", durationMs: number) =>
      composer?.flash(direction, durationMs);
    const clearFlash = () => composer?.clearFlash();
    const node = (nextRowId: string) => (
      <DefaultTextCell
        api={api}
        rowId={nextRowId}
        columnId="amount"
        crossField={false}
        ariaColIndex={1}
        {...defaultCellProps}
        composerRef={composerRef}
        flash={flash}
        clearFlash={clearFlash}
      />
    );
    const result = render(node(rowId));
    const rerender = (nextRowId: string) => result.rerender(node(nextRowId));
    return { rerender };
  };

  it("sets data-hbfs-grid-cell-flash=up on an upward change tick then clears it", () => {
    const listeners: Array<() => void> = [];
    let change: LastChange | undefined;
    const api = makeFlashApi(listeners, () => change);
    renderWithComposer(api, "r1");
    const cell = screen.getByRole("gridcell");
    expect(cell.getAttribute("data-hbfs-grid-cell-flash")).toBeNull();

    change = { previousValue: 10, value: 42, direction: "up" };
    act(() => listeners[0]?.());
    expect(cell.getAttribute("data-hbfs-grid-cell-flash")).toBe("up");

    act(() => vi.advanceTimersByTime(700));
    expect(cell.getAttribute("data-hbfs-grid-cell-flash")).toBeNull();
  });

  it("does not flash when getLastChange is undefined (net-zero burst)", () => {
    const listeners: Array<() => void> = [];
    const api = makeFlashApi(listeners, () => undefined);
    renderWithComposer(api, "r1");
    const cell = screen.getByRole("gridcell");
    act(() => listeners[0]?.());
    expect(cell.getAttribute("data-hbfs-grid-cell-flash")).toBeNull();
  });

  it("cancels a pending flash when the cell recycles to a new rowId", () => {
    const listeners: Array<() => void> = [];
    // Only r1 has a pending change; the recycled r2 has none, so any flash on the shared
    // pooled node after recycle would be the *wrong* rowId's stale flash.
    const api = makeFlashApi(listeners, (rowId) =>
      rowId === "r1" ? { previousValue: 10, value: 42, direction: "up" } : undefined,
    );
    const { rerender } = renderWithComposer(api, "r1");
    act(() => listeners[0]?.());
    const cell = screen.getByRole("gridcell");
    expect(cell.getAttribute("data-hbfs-grid-cell-flash")).toBe("up");

    // Recycle this pooled node to a different rowId before the flash timer fires.
    act(() => rerender("r2"));
    expect(cell.getAttribute("data-hbfs-grid-cell-flash")).toBeNull();
  });
});
