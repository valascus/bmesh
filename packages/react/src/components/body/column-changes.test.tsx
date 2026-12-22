// @vitest-environment happy-dom
/**
 * Random column changes against the layout the grid reports (P4, third review): order, pinning,
 * widths, and columns that change between text, format rules and an app renderer (T-RN-14).
 */
import { StrictMode } from "react";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import {
  childRows,
  createGrid,
  InMemoryAdapter,
  ok,
  type Adapter,
  type ColumnOverlay,
  type GridApi,
} from "@bmesh/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { stubViewportSize } from "../../hooks/test-viewport";
import { prng } from "../../../../core/src/fetch/soak.harness";
import { BMesh } from "../bmesh";

type Row = { id: string; childCount: number } & Record<string, unknown>;
beforeEach(() => {
  vi.stubGlobal("requestIdleCallback", (run: () => void) => setTimeout(run, 0));
  vi.stubGlobal("cancelIdleCallback", clearTimeout);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const IDS = ["a", "b", "c", "d", "e", "f", "g", "h"];
const kinds = ["text", "render", "format"] as const;

it.each(Array.from({ length: 12 }, (_, i) => [i + 1, i % 2 === 0, i % 4 > 1] as const))(
  "T-RN-14 column changes, seed %i, lines %s, strict %s",
  async (seed, lines, strict) => {
    const stub = stubViewportSize(200, 420);
    const rand = prng(seed);
    const pick = <T,>(l: readonly T[]): T => l[Math.floor(rand() * l.length)]!;
    const make = (id: string, childCount = 0): Row => ({
      id,
      childCount,
      ...Object.fromEntries(IDS.map((c) => [c, `${c}-${id}`])),
    });
    const adapter: Adapter<Row> = Object.assign(
      new InMemoryAdapter<Row>({
        rows: Array.from({ length: 60 }, (_, i) => make(`r${i}`, i % 3 === 0 ? 2 : 0)),
        columns: IDS.map((id) => ({ id, field: id, type: "string" as const, width: 100 })) as never,
        getRowId: (r) => r.id,
      }),
      { getChildren: async (id: string) => ok([make(`${id}x1`), make(`${id}x2`)]) },
    );
    const kind = new Map(IDS.map((id) => [id, pick(kinds)]));
    const overlays = (): ColumnOverlay<Row>[] =>
      IDS.flatMap((id) => {
        const k = kind.get(id);
        if (k === "text") return [];
        return [
          (k === "format"
            ? { id, cellClassName: "tone" }
            : {
                id,
                renderCell: ({ row }: { row: Row }) => <i>{`${id}-${row.id}`}</i>,
              }) as never,
        ];
      });
    const api: GridApi<Row> = createGrid<Row>({
      adapter,
      getRowId: (r) => r.id,
      columns: overlays(),
      ...(lines ? { childRows: childRows() } : {}),
    });
    const grid = <BMesh api={api} />;
    const { container } = render(strict ? <StrictMode>{grid}</StrictMode> : grid);
    const wait = (ms: number) =>
      act(async () => void (await new Promise((r) => setTimeout(r, ms))));
    await wait(150);
    const trace: string[] = [];
    const check = (full: boolean): string[] => {
      const out: string[] = [];
      const { columnLayout: l } = api.getSnapshot();
      const all = [...l.visibleStart, ...l.visibleMain, ...l.visibleEnd].map((c) => c.id);
      for (const row of container.querySelectorAll<HTMLElement>(
        ".bmesh-viewport [data-bmesh-row-id]",
      )) {
        if (row.closest(".bmesh-fit-probe") || row.hasAttribute("data-bmesh-child-status"))
          continue;
        const id = row.getAttribute("data-bmesh-row-id")!;
        const cells = [...row.querySelectorAll<HTMLElement>('[role="gridcell"]')];
        const shown = cells.map((c) => c.getAttribute("data-bmesh-column-id")!);
        const want = full ? all : all.filter((c) => shown.includes(c));
        if (shown.join() !== want.join()) out.push(`${id}: ${shown.join()} want ${want.join()}`);
        for (const cell of cells) {
          const c = cell.getAttribute("data-bmesh-column-id")!;
          const text = cell.textContent!.replace(/[▸▾]/u, "");
          if (text !== `${c}-${api.getRow(id)!.id}`) out.push(`${id}.${c}: "${text}"`);
          if (Number(cell.getAttribute("aria-colindex")) !== all.indexOf(c) + 1)
            out.push(`${id}.${c} colindex`);
          const box = cell.closest<HTMLElement>(".bmesh-cell-positioner") ?? cell;
          if (box.style.inlineSize !== `${l.widths[c]}px`)
            out.push(`${id}.${c} width ${box.style.inlineSize}`);
          const tone = cell.classList.contains("tone");
          if (tone !== (kind.get(c) === "format"))
            out.push(`${id}.${c} tone ${tone} (${kind.get(c)})`);
        }
        // Main cells start where the ones before them end.
        let left = 0;
        for (const { id: c } of l.visibleMain) {
          const cell = cells.find((e) => e.getAttribute("data-bmesh-column-id") === c);
          const box = cell?.closest<HTMLElement>(".bmesh-cell-positioner") ?? cell;
          if (box && Number.parseFloat(box.style.insetInlineStart) !== left)
            out.push(`${id}.${c} left ${box.style.insetInlineStart} want ${left}`);
          left += l.widths[c]!;
        }
      }
      return out;
    };
    const ops: Record<string, () => void> = {
      order: () => void api.setColumnOrder([...IDS].sort(() => rand() - 0.5)),
      pin: () => void api.setColumnPinning(pick(IDS), pick(["start", "end", null])),
      hide: () => void api.setColumnVisibility(pick(IDS), rand() < 0.6),
      width: () => void api.setColumnWidth(pick(IDS), 60 + Math.floor(rand() * 100)),
      kind: () => {
        kind.set(pick(IDS), pick(kinds));
        api.setColumnOverlays(overlays());
      },
      scroll: () => void api.setViewport({ scrollTop: Math.floor(rand() * 40) * 20 }),
      lines: () => {
        const chevron = pick([...container.querySelectorAll("[data-bmesh-tree-toggle]")]);
        if (chevron) fireEvent.click(chevron);
      },
      sort: () => void api.setSort([{ field: pick(IDS), direction: pick(["asc", "desc"]) }]),
    };
    let found: string[] = [];
    for (let i = 0; i < 50 && found.length === 0; i += 1) {
      const name = pick([...Object.keys(ops), "kind", "order"]);
      trace.push(name);
      act(() => ops[name]!());
      await wait(rand() < 0.5 ? 20 : 45);
      found = check(false);
      if (found.length === 0 && rand() < 0.2) {
        await wait(130);
        for (let n = 0; n < 24; n += 1) await wait(5);
        // The fill waits for real time, which a busy machine does not give.
        for (let n = 0; n < 20; n += 1) {
          found = check(api.getSnapshot().columnLayout.visibleMain.length < 9);
          if (found.length === 0) break;
          await wait(100);
        }
        trace.push("settle");
      }
    }
    stub.restore();
    expect(found, trace.slice(-6).join(" ")).toEqual([]);
  },
  60_000,
);
