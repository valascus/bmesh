// @vitest-environment happy-dom
/** The column fill under live patches that never pause (T-RN-21). */
import { act, cleanup, render } from "@testing-library/react";
import {
  createGrid,
  InMemoryAdapter,
  type Adapter,
  type GridApi,
  type PatchObserver,
} from "@bmesh/core";
import { afterEach, expect, it, vi } from "vitest";
import { stubViewportSize } from "../../hooks/test-viewport";
import { BMesh } from "../bmesh";

type Row = { id: string } & Record<string, unknown>;
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.each(["cell-update", "row-insert"])(
  "T-RN-21 rows get all their columns while %s patches keep coming",
  async (kind) => {
    vi.stubGlobal("requestIdleCallback", (run: () => void) => setTimeout(run, 0));
    vi.stubGlobal("cancelIdleCallback", clearTimeout);
    const viewport = stubViewportSize(320, 400);
    const columns = Array.from({ length: 20 }, (_, i) => `c${i}`);
    const make = (id: string): Row => ({
      id,
      ...Object.fromEntries(columns.map((c) => [c, `${c}-${id}`])),
    });
    const observers = new Set<PatchObserver<Row>>();
    const adapter: Adapter<Row> = Object.assign(
      new InMemoryAdapter<Row>({
        rows: Array.from({ length: 200 }, (_, i) => make(`r${i}`)),
        columns: columns.map((id) => ({
          id,
          field: id,
          type: "string" as const,
          width: 100,
        })) as never,
        getRowId: (r) => r.id,
      }),
      {
        subscribe: (observer: PatchObserver<Row>) => {
          observers.add(observer);
          return () => observers.delete(observer);
        },
      },
    );
    const api: GridApi<Row> = createGrid<Row>({ adapter, getRowId: (r) => r.id });
    let n = 0;
    const timer = setInterval(() => {
      n += 1;
      const patch =
        kind === "cell-update"
          ? { kind, rowId: "r1", field: "c0", value: `v${n}`, previousValue: `v${n - 1}` }
          : { kind, rowId: `n${n}`, row: make(`n${n}`), index: 150 };
      for (const observer of observers) observer.onPatches?.([patch] as never);
    }, 40);
    const { container } = render(<BMesh api={api} />);
    const cells = () =>
      container.querySelectorAll('[data-bmesh-row-id="r2"] [role="gridcell"]').length;
    for (let i = 0; i < 40 && (n < 40 || cells() < columns.length); i += 1) {
      await act(async () => void (await new Promise((r) => setTimeout(r, 200))));
    }
    clearInterval(timer);
    viewport.restore();
    expect(n).toBeGreaterThan(10);
    expect(cells()).toBe(columns.length);
  },
);
