// @vitest-environment happy-dom
/** REVIEW2 reproductions in React: each test fails on the reviewed code and names one defect. */
import { act, cleanup, fireEvent } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { prng, ROW, Server, type Item } from "../../../core/src/fetch/review2-soak.harness";
import {
  domProblems,
  focusedRow,
  mountView,
  stubLayout,
  type View,
  type ViewConfig,
} from "./review2-soak.harness";

afterEach(cleanup);
beforeAll(stubLayout);
// happy-dom does not parse escaped attribute selectors.
beforeAll(() => vi.stubGlobal("CSS", { escape: (value: string) => value }));
afterAll(() => vi.unstubAllGlobals());

const config: ViewConfig = {
  pagination: "offset",
  groupBy: [],
  count: "exact",
  native: true,
  inline: false,
  shared: false,
  blockSize: 10,
  maxBlocks: 100,
  rows: 200,
  regions: 1,
  accounts: 1,
  faults: false,
  renderer: false,
};
const open = async (count: number, over: Partial<ViewConfig> = {}): Promise<View> => {
  const server = new Server(prng(1));
  server.rows = Array.from(
    { length: count },
    (_, i): Item => ({
      id: `r${i}`,
      region: "R0",
      account: "A0",
      desk: null,
      n: i,
      v: 0,
      pos: i,
    }),
  );
  return mountView({ ...config, ...over }, server);
};
const focusOn = (view: View, rowId: string): void =>
  act(() =>
    view.container
      .querySelector<HTMLElement>(`[data-bmesh-row-id="${rowId}"] [data-bmesh-column-id="n"]`)!
      .focus(),
  );
const scrollTo = async (view: View, index: number): Promise<void> => {
  act(() => void view.api.setViewport({ scrollTop: index * ROW }));
  await view.rest();
};

describe("REVIEW2 in React", () => {
  it("REVIEW2-11 an invalidate while the focused row is scrolled away: DOM and grid agree on the focus", async () => {
    const view = await open(200);
    focusOn(view, "r5");
    await scrollTo(view, 60);
    expect(focusedRow()).toBe("r5");
    act(() => void view.api.invalidate("server push"));
    await view.rest();
    expect(document.activeElement).not.toBe(document.body);
    expect(focusedRow()).toBe(view.api.getSnapshot().focusedCell?.rowId);
    expect(domProblems(view)).toEqual([]);
  });

  it("REVIEW2-14 a locale change during an invalidate does not blank the rows on screen", async () => {
    const view = await open(200);
    act(() => void view.api.invalidate("server push"));
    act(() => void view.api.setLocale("pt-PT"));
    await view.rest();
    expect(domProblems(view)).toEqual([]);
  });

  it("REVIEW2-17 columns that scroll into view during an invalidate are not left blank", async () => {
    const view = await open(200);
    act(() => {
      for (const id of ["region", "account", "n", "v"]) view.api.setColumnWidth(id, 2000);
    });
    await view.rest();
    act(() => void view.api.invalidate("server push"));
    const scroller = view.container.querySelector<HTMLElement>(".bmesh-viewport")!;
    act(() => {
      scroller.scrollLeft = 6100;
      fireEvent.scroll(scroller);
      view.api.setViewport({ scrollLeft: 6100 });
    });
    await view.rest();
    const cells = [
      ...view.container.querySelectorAll('[data-bmesh-row-id] [data-bmesh-column-id="v"]'),
    ].filter((c) => c.closest(".bmesh-fit-probe") === null);
    expect(cells.length).toBeGreaterThan(0);
    expect(new Set(cells.map((c) => c.textContent))).toEqual(new Set(["0"]));
  });

  for (const renderer of [false, true]) {
    for (const how of ["invalidate", "reset"] as const) {
      const cells = renderer ? "with a custom renderer" : "text only";
      it(`REVIEW2-13 ${cells}: columns changed during a ${how} are not left blank`, async () => {
        const view = await open(200, { renderer });
        act(() => {
          if (how === "invalidate") view.api.invalidate("server push");
          else view.api.refresh({ mode: "reset" });
        });
        act(() => void view.api.setColumnPinning("n", "start"));
        await view.rest();
        expect(domProblems(view)).toEqual([]);
      });
    }
  }
});
