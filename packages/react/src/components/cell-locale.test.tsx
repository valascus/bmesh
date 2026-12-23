import { Profiler } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { createGrid, InMemoryAdapter } from "@bmesh/core";
import { createManualScheduler } from "@bmesh/core/testing";
import { BMesh } from "./bmesh";
import { useLayoutEffect, useRef } from "react";
import type { GridApi } from "@bmesh/core";
import { createHostCellWriter } from "./body/row-cells";

/** A host-element default cell written by its row's text writer (the VirtualRow path). */
const HostCell = ({
  api,
  rowId,
  columnId,
}: {
  api: GridApi<Row>;
  rowId: string;
  columnId: string;
}) => {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const writer = createHostCellWriter(api, rowId, ref.current!);
    writer.sync();
    const off = api.subscribeRow(rowId, () => writer.update());
    return () => {
      off();
      writer.dispose();
    };
  }, [api, rowId]);
  return (
    <div ref={ref} data-bmesh-row-id={rowId}>
      <div data-bmesh-column-id={columnId} data-bmesh-host-text="" />
    </div>
  );
};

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
  it("updates a mounted host cell text after setLocale without recreating the grid", async () => {
    const scheduler = createManualScheduler();
    const grid = makeGrid(scheduler);
    await act(async () => {
      await drain(scheduler);
    });

    const { container } = render(<HostCell api={grid} rowId="0" columnId="amount" />);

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
        <BMesh api={grid} />
      </Profiler>,
    );
    await act(async () => {
      await drain(scheduler);
    });

    // Sanity: the body cell mounted with en-US formatting.
    const cell = document.querySelector<HTMLElement>(
      '[role="gridcell"][data-bmesh-column-id="amount"]',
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
    const { container } = render(<HostCell api={grid} rowId="0" columnId="amount" />);

    expect(container.textContent).toBe("1.234,5");
    // The snapshot itself must also carry the new locale for snapshot-reading (custom) cells.
    expect(grid.getSnapshot().locale).toBe("de-DE");

    grid.destroy();
  });
});

describe("the words of a row's actions", () => {
  const mount = async (count: number) => {
    const scheduler = createManualScheduler();
    const grid = createGrid({
      adapter: new InMemoryAdapter<Row>({
        rows: Array.from({ length: count }, (_, i) => ({ id: String(i), amount: i })),
        columns: [{ id: "amount", field: "amount", type: "number" }],
        getRowId: (r) => r.id,
      }),
      columns: [
        {
          id: "actions",
          type: "actions",
          actions: ["a", "b", "c"].map((id) => ({
            id,
            label: id,
            scope: "row" as const,
            onClick: () => {},
          })),
        },
      ],
      getRowId: (r) => r.id,
      scheduler,
    });
    const view = render(<BMesh api={grid} />);
    const publish = (change: () => void) =>
      act(async () => {
        change();
        await drain(scheduler);
      });
    await publish(() => grid.setViewport({ containerHeight: 800, containerWidth: 600 }));
    return { grid, publish, kebabs: () => view.container.querySelectorAll(".bmesh-actions-kebab") };
  };

  it("T-RN-24 change with the messages of the grid", async () => {
    const { grid, publish, kebabs } = await mount(1);
    expect(kebabs()[0]!.getAttribute("aria-label")).toMatch(/^More actions/);
    await publish(() => {
      grid.setMessages({ "bmesh.actions.moreFor": "Mais: {rowName}" });
      grid.setViewport({ scrollLeft: 5 });
    });
    expect(kebabs()[0]!.getAttribute("aria-label")).toMatch(/^Mais: /);
  });

  it("T-RN-24 a sideways scroll does not ask every row", async () => {
    const readsOf = async (count: number): Promise<number> => {
      const { grid, publish, kebabs } = await mount(count);
      expect(kebabs()).toHaveLength(count);
      await publish(() => grid.setViewport({ scrollLeft: 5 }));
      const reads = vi.spyOn(grid, "getSnapshot");
      await publish(() => grid.setViewport({ scrollLeft: 10 }));
      cleanup();
      return reads.mock.calls.length;
    };
    const one = await readsOf(1);
    expect(one).toBeGreaterThan(0);
    expect(await readsOf(12)).toBe(one);
  });
});
