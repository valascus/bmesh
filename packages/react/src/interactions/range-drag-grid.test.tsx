/** @vitest-environment happy-dom */
/** The drag of a cell range in a mounted grid, and the copy of a long one (R-PRO-04, §8.13.1, E-159). */
import { act, cleanup, fireEvent } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { prng, Server, type Item } from "../../../core/src/fetch/soak.harness";
import { mountView, stubLayout, type View, type ViewConfig } from "../components/soak.harness";
import { cellCopy } from "./cell-copy";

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
const open = async (over: Partial<ViewConfig> = {}): Promise<View> => {
  const server = new Server(prng(1));
  server.rows = Array.from(
    { length: 200 },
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
const cell = (view: View, id: string, columnId = "n") =>
  view.container.querySelector<HTMLElement>(
    `[data-bmesh-row-id="${id}"] [data-bmesh-column-id="${columnId}"]`,
  )!;
const point = (clientY: number, more: object = {}) => ({
  clientX: 5,
  clientY,
  pointerType: "mouse",
  pointerId: 1,
  button: 0,
  buttons: 1,
  ...more,
});
const frame = () => act(() => new Promise((r) => setTimeout(r, 40)));
const ranges = (view: View) =>
  (view.api.getSnapshot().cellRanges ?? []).map(
    ({ anchor, focus }) => `${anchor.rowId} ${focus.rowId}`,
  );
const drag = async (view: View, from: string, to: string, more: object = {}) => {
  act(() => void fireEvent.pointerDown(cell(view, from), point(100, more)));
  act(() => void fireEvent.pointerMove(cell(view, to), point(200, more)));
  await frame();
};

describe("a drag in a mounted grid", () => {
  let restoreLayout: (() => void) | undefined;
  beforeAll(() => {
    restoreLayout = stubLayout();
    vi.stubGlobal("CSS", { escape: (value: string) => value });
  });
  afterAll(() => {
    vi.unstubAllGlobals();
    restoreLayout?.();
  });
  afterEach(cleanup);

  it("T-EX-27 Shift+press, the query changes, release without a move: no range between other rows", async () => {
    const view = await open();
    act(() => cell(view, "r3").focus());
    await frame();
    act(() => void fireEvent.pointerDown(cell(view, "r6"), point(100, { shiftKey: true })));
    act(() => void view.api.setSort([{ field: "n", direction: "desc" }]));
    await view.rest();
    act(() => void fireEvent.pointerUp(document.body, point(100, { shiftKey: true })));
    expect(ranges(view)).toEqual([]);
  });

  it("T-EX-28 the right button drags nothing out", async () => {
    const view = await open();
    await drag(view, "r3", "r6", { button: 2, buttons: 2 });
    act(() => void fireEvent.pointerUp(cell(view, "r6"), point(200, { button: 2 })));
    expect(ranges(view)).toEqual([]);
  });

  it("T-EX-28 a right click inside of a range keeps it, for a menu that copies it", async () => {
    const view = await open();
    await drag(view, "r3", "r6");
    act(() => void fireEvent.pointerUp(cell(view, "r6"), point(200)));
    expect(ranges(view)).toEqual(["r3 r6"]);
    act(() => void fireEvent.pointerDown(cell(view, "r4"), point(120, { button: 2 })));
    act(() => void fireEvent.pointerUp(cell(view, "r4"), point(120, { button: 2 })));
    expect(ranges(view)).toEqual(["r3 r6"]);
  });

  it("T-EX-28 another pointer neither moves the range nor ends the drag", async () => {
    const view = await open();
    await drag(view, "r3", "r6");
    const finger = { pointerType: "touch", pointerId: 7 };
    act(() => void fireEvent.pointerMove(cell(view, "r9"), point(300, finger)));
    await frame();
    act(() => void fireEvent.pointerUp(cell(view, "r9"), point(300, finger)));
    expect(ranges(view)).toEqual(["r3 r6"]);
    act(() => void fireEvent.pointerMove(cell(view, "r7"), point(230)));
    await frame();
    expect(ranges(view)).toEqual(["r3 r7"]);
  });

  it("T-EX-28 the button was released where nobody saw it: a move without buttons ends the drag", async () => {
    const view = await open();
    await drag(view, "r3", "r6", { buttons: 1 });
    act(() => void fireEvent.pointerMove(cell(view, "r9"), point(300, { buttons: 0 })));
    await frame();
    expect(ranges(view)).toEqual(["r3 r6"]);
  });

  it("T-EX-27 unmounted during the drag: no listener is left, nothing changes any more", async () => {
    const view = await open();
    const added = vi.spyOn(window, "addEventListener");
    const removed = vi.spyOn(window, "removeEventListener");
    await drag(view, "r3", "r6");
    view.unmount();
    expect(removed.mock.calls.length).toBeGreaterThanOrEqual(added.mock.calls.length);
    act(() => void fireEvent.pointerMove(document.body, point(400)));
    act(() => void fireEvent.pointerUp(document.body, point(400)));
    await frame();
    expect(ranges(view)).toEqual(["r3 r6"]);
    added.mockRestore();
    removed.mockRestore();
  });

  it("T-EX-27 the first row of the drag is deleted meanwhile: no range is left without its corner", async () => {
    const view = await open();
    await drag(view, "r3", "r6");
    const row = view.server.rows[3]!;
    view.server.rows.splice(3, 1);
    act(() => view.server.emit([{ kind: "row-delete", rowId: "r3", row, index: 3 }]));
    await view.rest();
    act(() => void fireEvent.pointerMove(cell(view, "r7"), point(230)));
    await frame();
    act(() => void fireEvent.pointerUp(cell(view, "r7"), point(230)));
    const [left] = view.api.getSnapshot().cellRanges ?? [];
    expect(
      left === undefined || view.container.querySelector(".bmesh-cell-range-selected") !== null,
    ).toBe(true);
  });

  it("T-EX-27 refresh({ mode: reset }) and another adapter end it", async () => {
    const view = await open();
    await drag(view, "r3", "r6");
    act(() => void view.api.refresh({ mode: "reset" }));
    await view.rest();
    act(() => void fireEvent.pointerMove(cell(view, "r7"), point(230)));
    await frame();
    act(() => void fireEvent.pointerUp(cell(view, "r7"), point(230)));
    expect(ranges(view)).toEqual([]);
  });

  it("T-EX-27 unmounted during the drag, with a frame on its way: nothing runs any more", async () => {
    const view = await open();
    act(() => void fireEvent.pointerDown(cell(view, "r3"), point(100)));
    act(() => void fireEvent.pointerMove(cell(view, "r6"), point(200)));
    const set = vi.spyOn(view.api, "setCellRanges");
    view.unmount();
    act(() => void fireEvent.pointerMove(document.body, point(400)));
    await frame();
    act(() => void fireEvent.pointerUp(document.body, point(400)));
    expect(set).not.toHaveBeenCalled();
  });

  it("T-EX-27 rows that are still loading are no end of a range", async () => {
    const view = await open({ maxPage: 20 });
    act(() => void fireEvent.pointerDown(cell(view, "r3"), point(100)));
    act(() => void fireEvent.pointerMove(cell(view, "r6"), point(200)));
    await frame();
    act(() => void view.api.setViewport({ scrollTop: 100 * 32 }));
    await act(() => view.clock.run(32));
    const slot = view.container.querySelector<HTMLElement>("[data-bmesh-placeholder-row]")!;
    expect(slot).not.toBeNull();
    act(() => void fireEvent.pointerMove(slot.firstElementChild ?? slot, point(300)));
    await frame();
    expect(ranges(view)).toEqual(["r3 r6"]);
  });

  it("T-EX-27 the focus stays where it is during the drag, whatever the grid publishes", async () => {
    const view = await open();
    act(() => cell(view, "r3").focus());
    await drag(view, "r3", "r6");
    const scroller = view.container.querySelector<HTMLElement>(".bmesh-viewport")!;
    act(() => scroller.focus()); // as a scroll sideways does
    act(() => void view.api.highlight(["r5"], "x"));
    await frame();
    expect(document.activeElement).toBe(scroller);
    act(() => void fireEvent.pointerUp(cell(view, "r6"), point(200, { buttons: 0 })));
    await frame();
    expect(document.activeElement).toBe(cell(view, "r6"));
  });

  it("T-EX-27 Shift+click from a group row: the range starts at the cell itself", async () => {
    const view = await open({ groupBy: ["region"], inline: true });
    const group = view.api.getSnapshot().rows[0]!.rowId;
    act(() => void view.api.toggleGroup(group));
    await view.rest();
    act(() => void view.api.focusCell(group));
    act(() => void fireEvent.pointerDown(cell(view, "r4"), point(100, { shiftKey: true })));
    act(() => void fireEvent.pointerUp(cell(view, "r4"), point(100, { buttons: 0 })));
    expect(ranges(view)).toEqual(["r4 r4"]);
  });

  it("T-EX-27 the pointer that is cancelled leaves the range, and the focus where it was", async () => {
    const view = await open();
    act(() => cell(view, "r3").focus());
    await drag(view, "r3", "r6");
    act(() => void fireEvent.pointerCancel(document.body, point(200)));
    act(() => void fireEvent.pointerMove(cell(view, "r9"), point(300)));
    await frame();
    expect(ranges(view)).toEqual(["r3 r6"]);
    expect(
      document.activeElement?.closest("[data-bmesh-row-id]")?.getAttribute("data-bmesh-row-id"),
    ).toBe("r3");
  });
});

describe("Ctrl+C on a range that outlives its window", () => {
  let restoreLayout: (() => void) | undefined;
  const written: string[] = [];
  beforeAll(() => {
    restoreLayout = stubLayout();
    vi.stubGlobal("CSS", { escape: (value: string) => value });
    Object.defineProperty(Navigator.prototype, "clipboard", {
      configurable: true,
      get: () => ({ writeText: async (t: string) => void written.push(t) }),
    });
  });
  afterAll(() => {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(Navigator.prototype, "clipboard");
    restoreLayout?.();
  });
  afterEach(() => {
    cleanup();
    written.length = 0;
  });
  const long = async (withCopier: boolean) => {
    const view = await open({ select: {} });
    if (withCopier) cellCopy().extend(view.api);
    act(() =>
      view.api.setCellRanges([
        { anchor: { rowId: "r2", columnId: "n" }, focus: { rowId: "r120", columnId: "n" } },
      ]),
    );
    act(() => void view.api.setViewport({ scrollTop: 115 * 32 }));
    await view.rest();
    return view;
  };
  const copy = async (view: View) => {
    act(() => void fireEvent.keyDown(cell(view, "r118"), { key: "c", ctrlKey: true }));
    await view.rest();
    return written.at(-1)?.split("\r\n");
  };
  const numbers = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, i) => String(from + i));

  it("T-EX-26 with cellCopy(): every row, also after an insert before it", async () => {
    const view = await long(true);
    const row = { ...view.server.rows[0]!, id: "new", n: 999 };
    view.server.rows.unshift(row);
    act(() => view.server.emit([{ kind: "row-insert", rowId: "new", row, index: 0 }]));
    await view.rest();
    expect(await copy(view)).toEqual(numbers(2, 120));
  });
  it("T-EX-26 with cellCopy(): its first row is deleted; never other rows than those between the corners", async () => {
    const view = await long(true);
    const row = view.server.rows[2]!;
    view.server.rows.splice(2, 1);
    act(() => view.server.emit([{ kind: "row-delete", rowId: "r2", row, index: 2 }]));
    await view.rest();
    expect([undefined, numbers(3, 120)]).toContainEqual(await copy(view));
  });
  it("T-EX-26 without it: nothing is written, not a part of the range", async () => {
    const view = await long(false);
    expect(await copy(view)).toBeUndefined();
  });
  it("T-EX-26 with cellCopy(): after a refresh that changed the values, the new ones", async () => {
    const view = await long(true);
    view.server.rows = view.server.rows.map((r) => ({ ...r, n: r.n + 1000 }));
    act(() => void view.api.refresh());
    await view.rest();
    expect(await copy(view)).toEqual(numbers(1002, 1120));
  });
});
