import { Profiler } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { createGrid, InMemoryAdapter } from "@hbfs-grid/core";
import { createManualScheduler } from "@hbfs-grid/core/testing";
import { HBFSGrid } from "./hbfs-grid";
import { DefaultTextCell } from "./default-text-cell";

interface Row {
  id: string;
  amount: number;
}

afterEach(() => {
  cleanup();
});

const makeGrid = (scheduler: ReturnType<typeof createManualScheduler>) => {
  const adapter = new InMemoryAdapter<Row>({
    rows: [{ id: "0", amount: 1234.5 }],
    columns: [{ id: "amount", field: "amount", type: "number" }],
    getRowId: (r) => r.id,
  });
  return createGrid({ adapter, getRowId: (r) => r.id, scheduler });
};

const drain = async (scheduler: ReturnType<typeof createManualScheduler>): Promise<void> => {
  for (let i = 0; i < 5; i += 1) {
    scheduler.tick();
    await Promise.resolve();
    await Promise.resolve();
  }
};

describe("cell re-formats on setLocale", () => {
  it("updates a mounted DefaultTextCell text after setLocale without recreating the grid", async () => {
    const scheduler = createManualScheduler();
    const grid = makeGrid(scheduler);
    await act(async () => {
      await drain(scheduler);
    });

    const { container } = render(
      <DefaultTextCell
        api={grid}
        rowId="0"
        columnId="amount"
        columnType="number"
        crossField={false}
        ariaColIndex={1}
        ariaSelected={false}
        ariaCurrent={false}
        className="hbfs-grid-cell"
        dataFocused={false}
        interactions={{}}
      />,
    );

    const before = container.textContent;
    // Sanity: the en-US default formatting produced a non-empty grouped number.
    expect(before).toBe("1,234.5");

    act(() => {
      grid.setLocale("de-DE");
    });

    const after = container.textContent;
    // de-DE groups with "." and uses "," as the decimal separator => formatting differs from en-US.
    expect(after).not.toBe(before);
    expect(after).toBe("1.234,5");

    grid.destroy();
  });

  it("does NOT re-render GridView/RowPool on setLocale (ADR-0012 imperative update)", async () => {
    const scheduler = createManualScheduler();
    const grid = makeGrid(scheduler);
    let commits = 0;
    render(
      <Profiler id="grid" onRender={() => (commits += 1)}>
        <HBFSGrid api={grid} />
      </Profiler>,
    );
    await act(async () => {
      await drain(scheduler);
    });

    // Sanity: the body cell mounted with en-US formatting.
    const cell = document.querySelector<HTMLElement>(
      '[role="gridcell"][data-hbfs-grid-column-id="amount"]',
    );
    expect(cell?.textContent).toBe("1,234.5");

    const commitsBeforeLocale = commits;
    act(() => {
      grid.setLocale("de-DE");
    });
    // ADR-0012: no React re-render — gridListeners must NOT fire, so no new Profiler commit.
    expect(commits).toBe(commitsBeforeLocale);
    // The mounted cell re-formats via the imperative cell/row channel fan-out.
    expect(cell?.textContent).toBe("1.234,5");

    const commitsBeforeMessages = commits;
    act(() => {
      grid.setMessages({ "grid.loading": "x" });
    });
    expect(commits).toBe(commitsBeforeMessages);

    grid.destroy();
  });

  it("a cell mounted AFTER setLocale reads the new locale from the current snapshot", async () => {
    const scheduler = createManualScheduler();
    const grid = makeGrid(scheduler);
    await act(async () => {
      await drain(scheduler);
    });

    act(() => {
      grid.setLocale("de-DE");
    });

    // Mount a fresh cell only AFTER setLocale (mirrors a cell scrolling into view post-change).
    const { container } = render(
      <DefaultTextCell
        api={grid}
        rowId="0"
        columnId="amount"
        columnType="number"
        crossField={false}
        ariaColIndex={1}
        ariaSelected={false}
        ariaCurrent={false}
        className="hbfs-grid-cell"
        dataFocused={false}
        interactions={{}}
      />,
    );

    expect(container.textContent).toBe("1.234,5");
    // The snapshot itself must also carry the new locale for snapshot-reading (custom) cells.
    expect(grid.getSnapshot().locale).toBe("de-DE");

    grid.destroy();
  });
});
