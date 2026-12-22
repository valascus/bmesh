// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { startTransition, Suspense, use, useState, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CellFormatConfig, GridApi, RowFormatConfig } from "@bmesh/core";
import { useGridInteractions } from "../interactions/use-grid-interactions";
import { useCellFormatComposer } from "./use-cell-format-composer";
import { useRowFormatComposer } from "./use-format-composer";

afterEach(() => cleanup());

interface Row {
  id: string;
  amount: number;
}

const NEVER = new Promise<never>(() => {});
const NO_HIGHLIGHTS = new Map<string, ReadonlySet<string>>();

/** Shows `children("old")`, then starts a render with "next" that suspends and never commits. */
const Discarded = ({ children }: { children: (phase: "old" | "next") => ReactNode }) => {
  const [phase, setPhase] = useState<"old" | "next">("old");
  return (
    <Suspense fallback="waiting">
      <button type="button" onClick={() => startTransition(() => setPhase("next"))}>
        next
      </button>
      {children(phase)}
      {phase === "next" ? <Hang /> : null}
    </Suspense>
  );
};
const Hang = () => use(NEVER);

const discardRender = async (): Promise<void> => {
  await act(async () => {
    fireEvent.click(screen.getByText("next"));
  });
  expect(screen.queryByText("waiting")).toBeNull();
};

const patchable = () => {
  const listeners = new Set<() => void>();
  const row: Row = { id: "a", amount: 1 };
  const api = {
    subscribeRow: (_rowId: string, listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getRow: () => row,
    getCellValue: () => row.amount,
  } as unknown as GridApi<Row>;
  return { api, patch: () => listeners.forEach((listener) => listener()) };
};

describe("a render that React discards changes nothing on the screen (R-NFR-05)", () => {
  it("a row patch derives the cell from the committed format rules", async () => {
    const { api, patch } = patchable();
    const configs: Record<string, CellFormatConfig<Row>> = {
      old: { cellClassRules: { old: () => true } },
      next: { cellClassRules: { next: () => true } },
    };
    const Cell = ({ phase }: { phase: string }) => {
      const { ref } = useCellFormatComposer({
        api,
        rowId: "a",
        columnId: "amount",
        locale: undefined,
        messages: undefined,
        config: configs[phase],
      });
      return <div ref={ref} className="cell" data-testid="box" />;
    };
    render(<Discarded>{(phase) => <Cell phase={phase} />}</Discarded>);
    await discardRender();
    patch();
    expect(screen.getByTestId("box").className).toBe("cell old");
  });

  it("a row patch derives the row from the committed format rules", async () => {
    const { api, patch } = patchable();
    const formats: Record<string, RowFormatConfig<Row>> = {
      old: { rowClassName: "old" },
      next: { rowClassName: "next" },
    };
    const Box = ({ phase }: { phase: string }) => {
      const ref = useRowFormatComposer({
        api,
        rowId: "a",
        locale: undefined,
        messages: undefined,
        highlights: NO_HIGHLIGHTS,
        rowFormat: formats[phase],
      });
      return <div ref={ref} className="row" data-testid="box" />;
    };
    render(<Discarded>{(phase) => <Box phase={phase} />}</Discarded>);
    await discardRender();
    patch();
    expect(screen.getByTestId("box").className).toBe("row old");
  });

  it("the grid's handlers announce through the committed options", async () => {
    const announced = { old: vi.fn(), next: vi.fn() };
    // Ctrl+C with nothing focused announces that there is nothing to copy.
    const api = {
      getSnapshot: () => ({
        selection: { kind: "explicit", rowIds: new Set() },
        rows: [],
        rowIdByIndex: [],
        columnLayout: { visibleStart: [], visibleMain: [], visibleEnd: [] },
      }),
      _displayRows: () => ({ size: () => 0, indexOf: () => undefined, rowAt: () => undefined }),
    } as unknown as GridApi<Row>;
    const GridBox = ({ phase }: { phase: "old" | "next" }) => {
      const { onViewportKeyDown } = useGridInteractions(api, { onAnnounce: announced[phase] });
      return <div data-testid="box" tabIndex={-1} onKeyDown={onViewportKeyDown} />;
    };
    render(<Discarded>{(phase) => <GridBox phase={phase} />}</Discarded>);
    await discardRender();
    await act(async () => {
      fireEvent.keyDown(screen.getByTestId("box"), { key: "c", ctrlKey: true });
    });
    expect(announced.next).not.toHaveBeenCalled();
    expect(announced.old).toHaveBeenCalled();
  });
});
