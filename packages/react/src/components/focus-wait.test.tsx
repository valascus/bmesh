// @vitest-environment happy-dom
/**
 * The focus while its row is not drawn, or is drawn outside the window. T-KB-29 and 30 are about a key that
 * waits for its cell to be drawn (`use-grid-interactions.ts`, `pendingMove`, at most 1 s on the real clock).
 */
import { act, cleanup, fireEvent } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { prng, ROW, Server } from "../../../core/src/fetch/soak.harness";
import { mountView, stubLayout, type ViewConfig } from "./soak.harness";
import { internalOf } from "../internal-api";

const config: ViewConfig = {
  pagination: "offset",
  groupBy: [],
  count: "exact",
  native: true,
  inline: false,
  shared: false,
  blockSize: 10,
  maxBlocks: 14,
  rows: 200,
  regions: 12,
  accounts: 8,
  faults: false,
  renderer: false,
  select: {},
};
afterEach(cleanup);
beforeAll(() => void stubLayout());
beforeAll(() => vi.stubGlobal("CSS", { escape: (value: string) => value }));
afterAll(() => vi.unstubAllGlobals());

const real = (ms: number): Promise<void> =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));
const start = async (hasScrollEvents = true, groupBy: readonly string[] = []) => {
  const server = new Server(prng(1));
  server.seed(config.rows, groupBy.length > 0 ? 1 : config.regions, config.accounts);
  const view = await mountView({ ...config, groupBy }, server);
  const cell = view.container.querySelector<HTMLElement>(
    "[data-bmesh-row-id] [data-bmesh-column-id]",
  )!;
  act(() => cell.focus());
  const scroller = view.container.querySelector<HTMLElement>(".bmesh-viewport")!;
  if (hasScrollEvents) {
    // As a browser does, and happy-dom does not: a new `scrollTop` is followed by an event.
    let top = 0;
    Object.defineProperty(scroller, "scrollTop", {
      configurable: true,
      get: () => top,
      set(value: number) {
        if (value === top) return;
        top = value;
        setTimeout(() => act(() => void fireEvent.scroll(scroller)));
      },
    });
  }
  const press = (key: string, more = {}): void =>
    void act(() => void fireEvent.keyDown(document.activeElement!, { key, ...more }));
  const stops = (): number => view.container.querySelectorAll('[tabindex="0"]').length;
  return { ...view, press, stops };
};

/** The user sorts and scrolls elsewhere while `End` waits for a far row: the focused row is gone. */
const leave = async (hasScrollEvents: boolean): Promise<number[]> => {
  const { api, press, run, stops } = await start(hasScrollEvents);
  press("End", { ctrlKey: true });
  act(() => void api.setSort([{ field: "n", direction: "desc" }]));
  act(() => void api.setViewport({ scrollTop: 50 * ROW }));
  await run(2_000);
  const out = [stops()];
  for (let i = 0; i < 4; i += 1) {
    await real(400);
    await run(200);
  }
  return [...out, stops()];
};

it("T-KB-29 a grid whose key waited for a far row has one tab stop once the wait is over", async () => {
  expect((await leave(true)).at(-1)).toBe(1);
});

it("T-KB-29 also while it waits, and when no scroll event ever ends the wait", async () => {
  expect(await leave(false)).toEqual([1, 1]);
});

it("T-KB-30 Ctrl+A while a key waits for its cell runs once the cell is there", async () => {
  const { api, press, run } = await start();
  press("End", { ctrlKey: true }); // the last row, which is not loaded
  press("a", { ctrlKey: true });
  const atOnce = api.getSelection().base;
  await run(2_000);
  await real(300);
  await run(100);
  expect({ atOnce, later: api.getSelection().base }).toEqual({ atOnce: "none", later: "all" });
});

for (const groupBy of [[], ["region"]]) {
  it(`T-KB-31 the focused row outside the window follows its place when a far block lands (${groupBy.length > 0 ? "grouped" : "flat"})`, async () => {
    const { api, container, server, run, rest } = await start(true, groupBy);
    act(() => void api.expandAllGroups());
    await rest();
    const scrollTo = async (index: number): Promise<void> => {
      act(() => void api.setViewport({ scrollTop: index * ROW }));
      await run(1_000);
    };
    await scrollTo(60);
    const id = internalOf(api)._displayRows().rowAt(65)!.rowId!;
    const rowOf = () => container.querySelector<HTMLElement>(`[data-bmesh-row-id="${id}"]`)!;
    act(() => rowOf().querySelector<HTMLElement>("[data-bmesh-column-id]")!.focus());
    await scrollTo(0);
    // Another user moves a far row to just before it. The list is as long as it was.
    const pos = server.rows.find((row) => row.id === id)!.pos;
    const far = server.rows.at(-1)!;
    server.rows = server.rows.map((row) => (row === far ? { ...row, pos: pos - 0.5 } : row));
    act(() => void api.refresh()); // reads the window only
    await rest();
    // A scroll reads ahead: the block of the focused row lands, and the window stays as it is.
    for (let i = 1; i < 60 && internalOf(api)._displayRows().indexOf(id) !== 66; i += 1)
      await scrollTo(i);
    const index = internalOf(api)._displayRows().indexOf(id)!;
    expect(index).toBe(66);
    const { top } = rowOf().closest<HTMLElement>(".bmesh-row-positioner")!.style;
    expect({ top, aria: rowOf().getAttribute("aria-rowindex") }).toEqual({
      top: `${index * ROW}px`,
      aria: String(index + 2),
    });
  });
}
