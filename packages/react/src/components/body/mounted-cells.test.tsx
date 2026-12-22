// @vitest-environment happy-dom
/**
 * Cells whose owner, columns or patches change while they are mounted (P4, third review): the rule
 * "one owner per element", patches at the edge of a commit, and rows hidden by Suspense or an error.
 */
import { Component, Suspense, useLayoutEffect, type ReactNode } from "react";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import {
  childRows,
  createGrid,
  getChildRowId,
  InMemoryAdapter,
  ok,
  type Adapter,
  type ColumnOverlay,
  type GridApi,
  type PatchObserver,
} from "@bmesh/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stubViewportSize, type ViewportStub } from "../../hooks/test-viewport";
import { BMesh } from "../bmesh";

type Row = { id: string; childCount?: number } & Record<string, unknown>;
let viewport: ViewportStub;
beforeEach(() => {
  viewport = stubViewportSize(320, 900);
});
afterEach(() => {
  cleanup();
  viewport.restore();
});
/** The row id of a line of row r0. */
const line = (id: string): string => getChildRowId("r0", id);
const settle = (ms = 200): Promise<void> =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
const overlay = (value: object): ColumnOverlay<Row> => value as unknown as ColumnOverlay<Row>;

const setup = async (options: {
  columns: readonly string[];
  overlays?: readonly ColumnOverlay<Row>[];
  lines?: boolean;
  grid?: object;
  rows?: number;
  width?: number;
}) => {
  const text = (id: string, column: string) => `${column}-${id}`;
  const make = (id: string, childCount?: number): Row => ({
    id,
    ...Object.fromEntries(options.columns.map((c) => [c, text(id, c)])),
    ...(childCount === undefined ? {} : { childCount }),
  });
  const rows = Array.from({ length: options.rows ?? 4 }, (_, i) => make(`r${i}`, i === 0 ? 2 : 0));
  const observers = new Set<PatchObserver<Row>>();
  const adapter: Adapter<Row> = Object.assign(
    new InMemoryAdapter<Row>({
      rows,
      columns: options.columns.map((id) => ({
        id,
        field: id,
        type: "string" as const,
        width: options.width ?? 100,
      })) as never,
      getRowId: (r) => r.id,
    }),
    {
      getChildren: async (id: string) => ok([make(`${id}x1`), make(`${id}x2`)]),
      subscribe: (observer: PatchObserver<Row>) => {
        observers.add(observer);
        return () => observers.delete(observer);
      },
    },
  );
  const emit = (patches: readonly unknown[]): void => {
    for (const o of observers) o.onPatches?.(patches as never);
  };
  const api: GridApi<Row> = createGrid<Row>({
    adapter,
    getRowId: (r) => r.id,
    ...options.grid,
    ...(options.lines ? { childRows: childRows() } : {}),
    ...(options.overlays ? { columns: options.overlays } : {}),
  });
  const view = render(<BMesh api={api} />);
  await settle();
  const row = (id: string) =>
    view.container.querySelector<HTMLElement>(`[data-bmesh-row-id="${id}"]`)!;
  const cell = (id: string, column: string) =>
    row(id).querySelector<HTMLElement>(`[role="gridcell"][data-bmesh-column-id="${column}"]`)!;
  const change = async (run: () => void): Promise<void> => {
    act(run);
    await settle();
  };
  return { api, view, row, cell, change, emit };
};

describe("mounted cells", () => {
  it("T-RN-15 a pinned text cell that becomes the chevron cell shows its text once", async () => {
    const { api, cell, change } = await setup({ columns: ["a", "b", "c"], lines: true });
    await change(() => {
      api.setColumnPinning("a", "start");
      api.setColumnPinning("b", "start");
    });
    expect(cell("r0", "b").textContent).toBe("b-r0");
    await change(() => void api.setColumnVisibility("a", false));
    expect(cell("r0", "b").querySelector("[data-bmesh-tree-toggle]")).not.toBeNull();
    expect(cell("r0", "b").textContent!.replace(/[▸▾]/u, "")).toBe("b-r0");
  });

  it("T-RN-16 a cell with format rules that gets a renderer at run time shows only the renderer", async () => {
    const { api, cell, change } = await setup({
      columns: ["a", "b", "c"],
      overlays: [overlay({ id: "b", cellClassName: "tone" })],
    });
    expect(cell("r1", "b").textContent).toBe("b-r1");
    await change(
      () =>
        void api.setColumnOverlays([
          overlay({ id: "b", cellClassName: "tone", renderCell: () => <i>drawn</i> }),
        ]),
    );
    expect(cell("r1", "b").textContent).toBe("drawn");
    await change(() => void api.setColumnOverlays([overlay({ id: "b", cellClassName: "tone" })]));
    expect(cell("r1", "b").textContent).toBe("b-r1");
  });

  it("T-RN-17 a patch whose frame comes between a cell's commit and its passive effects is shown", async () => {
    let patch: (() => void) | undefined;
    /** Set while the test decides when the frame of the patches comes. */
    let held: (() => void)[] | undefined;
    const scheduler = {
      scheduleFrame(run: () => void) {
        if (held) {
          held.push(run);
          return () => {};
        }
        const frame = requestAnimationFrame(run);
        return () => cancelAnimationFrame(frame);
      },
      scheduleAfter(ms: number, run: () => void) {
        const timer = setTimeout(run, ms);
        return () => clearTimeout(timer);
      },
      now: () => performance.now(),
    };
    const Cell = ({ value }: { value: unknown }) => {
      useLayoutEffect(() => {
        const run = patch;
        patch = undefined;
        run?.();
      }, []);
      return <i>{String(value)}</i>;
    };
    const { api, cell, change, emit } = await setup({
      columns: ["a", "b", "c"],
      grid: { scheduler },
      overlays: [
        overlay({ id: "b", renderCell: ({ value }: { value: unknown }) => <Cell value={value} /> }),
      ],
    });
    await change(() => void api.setColumnVisibility("b", false));
    patch = () => {
      held = [];
      emit([{ kind: "cell-update", rowId: "r1", field: "b", value: "new", previousValue: "b-r1" }]);
      const frame = held;
      held = undefined;
      for (const run of frame) run();
    };
    await change(() => void api.setColumnVisibility("b", true));
    await settle();
    expect(api.getCellValue("r1", "b")).toBe("new");
    expect(cell("r1", "b").textContent).toBe("new");
  });

  it("T-RN-18 a wider container shows its columns without a scroll", async () => {
    viewport.size.width = 330;
    const columns = Array.from({ length: 60 }, (_, i) => `c${i}`);
    const { api, change, row } = await setup({ columns, rows: 200 });
    // Rows that enter by a small scroll: no idle callback here (Safari), so no fill is due.
    for (const top of [64, 128, 192]) {
      await change(() => void api.setViewport({ scrollTop: top }));
    }
    const last = api.getSnapshot().rows.at(-1)!.rowId!;
    viewport.size.width = 640;
    await change(() => void api.setViewport({ containerWidth: 640 }));
    await settle(400);
    expect(api.getSnapshot().viewport.containerWidth).toBe(640);
    const shown = [...row(last).querySelectorAll("[data-bmesh-column-id]")].map((c) =>
      c.getAttribute("data-bmesh-column-id"),
    );
    expect(shown).toEqual(expect.arrayContaining(["c0", "c1", "c2", "c3", "c4", "c5", "c6"]));
  });

  it.each(["renderer", "Suspense"] as const)(
    "T-RN-19 %s: a row that is hidden and shown again keeps its cells and follows patches",
    async (how) => {
      let blocked: Promise<void> | undefined;
      const Blocker = () => {
        if (blocked) throw blocked;
        return null;
      };
      const { api, cell, row, emit, view } = await setup({
        columns: ["a", "b", "c"],
        overlays: [
          overlay({ id: "b", renderCell: ({ rowId }: { rowId: string }) => <i>{rowId}</i> }),
        ],
      });
      const tree = () => (
        <Suspense fallback={<p>wait</p>}>
          <BMesh api={api} />
          {how === "Suspense" ? <Blocker /> : null}
        </Suspense>
      );
      view.rerender(tree());
      await settle();
      let release = () => {};
      blocked = new Promise((resolve) => (release = resolve));
      view.rerender(tree());
      await settle();
      emit([{ kind: "cell-update", rowId: "r1", field: "a", value: "new", previousValue: "a-r1" }]);
      await settle();
      blocked = undefined;
      await act(async () => release());
      view.rerender(tree());
      await settle();
      expect(cell("r1", "a").textContent).toBe("new");
      expect(
        [...row("r1").querySelectorAll("[data-bmesh-column-id]")].map((c) => c.textContent),
      ).toEqual(["new", "r1", "c-r1"]);
      emit([{ kind: "cell-update", rowId: "r1", field: "a", value: "n2", previousValue: "new" }]);
      await settle();
      expect(cell("r1", "a").textContent).toBe("n2");
    },
  );

  it("T-RN-20 an error in an app renderer, caught around the grid, leaves no text cells behind", async () => {
    let broken = false;
    class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
      override state = { failed: false };
      static getDerivedStateFromError = () => ({ failed: true });
      override render() {
        return this.state.failed ? (
          <button onClick={() => this.setState({ failed: false })}>again</button>
        ) : (
          this.props.children
        );
      }
    }
    const { api, view, row, emit } = await setup({
      columns: ["a", "b", "c"],
      overlays: [
        overlay({
          id: "b",
          renderCell: ({ rowId }: { rowId: string }) => {
            if (broken) throw new Error("renderer");
            return <i>{rowId}</i>;
          },
        }),
      ],
    });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    view.rerender(
      <Boundary>
        <BMesh api={api} />
      </Boundary>,
    );
    await settle();
    broken = true;
    emit([{ kind: "cell-update", rowId: "r1", field: "c", value: "new", previousValue: "c-r1" }]);
    await settle();
    expect(view.container.querySelector("[data-bmesh-row-id]")).toBeNull();
    broken = false;
    act(() => void fireEvent.click(view.container.querySelector("button")!));
    await settle();
    expect(
      [...row("r1").querySelectorAll("[data-bmesh-column-id]")].map((c) => c.textContent),
    ).toEqual(["a-r1", "r1", "new"]);
    log.mockRestore();
  });

  it("T-KB-20 the keyboard opens the lines when the first column has an app renderer", async () => {
    const { api, cell, change, row } = await setup({
      columns: ["a", "b"],
      lines: true,
      overlays: [
        overlay({ id: "a", renderCell: ({ rowId }: { rowId: string }) => <i>{rowId}</i> }),
      ],
    });
    act(() => cell("r0", "a").focus());
    await change(() => void fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" }));
    const right = row(line("r0x1")) !== null;
    if (!right) {
      act(() => cell("r0", "a").focus());
      await change(() => void fireEvent.keyDown(document.activeElement!, { key: "Enter" }));
    }
    expect({ right, enter: row(line("r0x1")) !== null }).toEqual({ right: true, enter: true });
    void api;
  });

  it("T-KB-25 F2 in a chevron cell reaches the app's control, never the chevron", async () => {
    const { cell } = await setup({
      columns: ["a", "b"],
      lines: true,
      overlays: [overlay({ id: "a", renderCell: () => <a href="#x">link</a> })],
    });
    act(() => cell("r0", "a").focus());
    act(() => void fireEvent.keyDown(document.activeElement!, { key: "F2" }));
    expect(document.activeElement!.tagName).toBe("A");
    act(() => void fireEvent.keyDown(document.activeElement!, { key: "Escape" }));
    expect(document.activeElement).toBe(cell("r0", "a"));
  });

  it.each(["pointer", "focus"] as const)(
    "T-KB-21 a key after a %s move to another cell acts there, not on a row still awaited",
    async (how) => {
      const { api, cell, change } = await setup({ columns: ["a", "b"], rows: 200 });
      act(() => cell("r1", "a").focus());
      const seen: unknown[] = [];
      act(() => {
        fireEvent.keyDown(document.activeElement!, { key: "End", ctrlKey: true });
        if (how === "pointer") fireEvent.pointerDown(cell("r2", "b"), { button: 0, pointerId: 1 });
        cell("r2", "b").focus();
        if (how === "pointer") fireEvent.pointerUp(cell("r2", "b"), { button: 0, pointerId: 1 });
      });
      seen.push(api.getSnapshot().focusedCell?.rowId);
      act(() => void fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" }));
      seen.push(api.getSnapshot().focusedCell?.rowId);
      await change(() => {});
      await settle(600);
      seen.push(api.getSnapshot().focusedCell?.rowId);
      expect(seen).toEqual(["r2", "r3", "r3"]);
    },
  );

  it("T-TR-26 a chevron in a pinned pane follows expansion, patches and unpinning", async () => {
    const { api, row, cell, change, emit } = await setup({
      columns: ["a", "b", "c"],
      lines: true,
    });
    await change(() => void api.setColumnPinning("a", "start"));
    await change(() => void fireEvent.click(row("r0").querySelector("[data-bmesh-tree-toggle]")!));
    expect(cell(line("r0x1"), "a").textContent).toBe("a-r0x1");
    await change(() =>
      emit([{ kind: "cell-update", rowId: "r0", field: "a", value: "new", previousValue: "a-r0" }]),
    );
    expect(cell("r0", "a").textContent).toBe("▾new");
    await change(() => void api.setColumnPinning("a", null));
    expect(cell("r0", "a").textContent).toBe("▾new");
    expect(cell(line("r0x2"), "a").textContent).toBe("a-r0x2");
  });
});
