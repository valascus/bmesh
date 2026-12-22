import {
  createGrid,
  geometryOf,
  InMemoryAdapter,
  type GeometryProvider,
  type GridApi,
} from "@bmesh/core";
import { createManualScheduler } from "@bmesh/core/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { linkScrollX } from "./link-scroll-x";

interface Row {
  id: string;
}

const grids: GridApi<Row>[] = [];
afterEach(() => {
  for (const api of grids.splice(0)) api.destroy();
});

/** A grid with a fake scroller: it clamps, and reports a scroll event one frame after a write. */
const makeGrid = (max: number, start = 0) => {
  const adapter = new InMemoryAdapter<Row>({
    rows: [{ id: "1" }],
    columns: [{ id: "id", field: "id", type: "string" }],
    getRowId: (row) => row.id,
  });
  const getRows = vi.spyOn(adapter, "getRows");
  const scheduler = createManualScheduler();
  const api = createGrid<Row>({ adapter, getRowId: (row) => row.id, scheduler });
  grids.push(api);
  let left = start;
  let dirty = false;
  const writes: { px: number; origin: string }[] = [];
  const moveTo = (px: number): void => {
    const next = Math.min(max, Math.max(0, px));
    if (next === left) return;
    left = next;
    dirty = true;
  };
  const provider: GeometryProvider = {
    measure: () => {
      throw new Error("linking must not measure");
    },
    rowElement: () => null,
    cellElement: () => null,
    setScrollLeft(px, origin) {
      writes.push({ px, origin });
      moveTo(px);
    },
    scrollLeft: () => left,
  };
  geometryOf(api).attach(provider);
  /** The browser's scroll event of this frame. */
  const dispatch = (): void => {
    if (!dirty) return;
    dirty = false;
    api.setViewport({ scrollLeft: left });
  };
  return { api, getRows, scheduler, writes, moveTo, dispatch, left: () => left };
};
type Fake = ReturnType<typeof makeGrid>;

const frame = (fakes: readonly Fake[]): void => {
  for (const fake of fakes) fake.dispatch();
  for (const fake of fakes) fake.scheduler.tick();
};
const settle = async (fakes: readonly Fake[]): Promise<void> => {
  for (let i = 0; i < 6; i += 1) {
    frame(fakes);
    await Promise.resolve();
    await Promise.resolve();
  }
};

describe("linkScrollX (§7.12)", () => {
  it("T-LK-05 copies the offset once on enable", () => {
    const [a, b] = [makeGrid(1000, 40), makeGrid(1000, 90)];
    linkScrollX([a.api, b.api], { initialFrom: 1 });
    expect(a.writes).toEqual([{ px: 90, origin: "link" }]);
    expect(b.writes).toEqual([]);
  });

  it("T-LK-05 follows with one write per frame, no store publication and no fetch", async () => {
    const fakes = [makeGrid(1000), makeGrid(1000), makeGrid(1000)] as const;
    const [a, b, c] = fakes;
    linkScrollX([a.api, b.api, c.api]);
    await settle(fakes);
    const fetches = b.getRows.mock.calls.length;

    for (const px of [10, 20, 30]) {
      a.moveTo(px);
      a.dispatch();
      a.dispatch();
    }
    frame(fakes);
    expect(b.writes).toEqual([{ px: 30, origin: "link" }]);
    expect(c.writes).toEqual([{ px: 30, origin: "link" }]);
    await settle(fakes);
    expect(a.writes).toEqual([]);
    expect(b.writes).toHaveLength(1);
    expect(b.getRows.mock.calls.length).toBe(fetches);
  });

  it("T-LK-05 vertical scroll is never linked and moves below 0.5 px are ignored", async () => {
    const fakes = [makeGrid(1000), makeGrid(1000)] as const;
    const [a, b] = fakes;
    linkScrollX([a.api, b.api]);
    a.api.setViewport({ scrollTop: 0, containerHeight: 10 });
    a.moveTo(0.4);
    await settle(fakes);
    expect(b.writes).toEqual([]);
  });

  it("T-LK-06 an offset beyond the other grid's max is clamped and not sent back (E-143)", async () => {
    const fakes = [makeGrid(1000), makeGrid(300)] as const;
    const [a, b] = fakes;
    linkScrollX([a.api, b.api]);
    a.moveTo(800);
    await settle(fakes);
    expect([a.left(), b.left()]).toEqual([800, 300]);
    expect(a.writes).toEqual([]);
    // The first real scroll of the clamped grid is not mistaken for an echo.
    b.moveTo(290);
    await settle(fakes);
    expect([a.left(), b.left()]).toEqual([290, 290]);
  });

  it("T-LK-06 an echo that arrives after a newer write does not pull the source back", async () => {
    const fakes = [makeGrid(5000), makeGrid(5000)] as const;
    const [a, b] = fakes;
    linkScrollX([a.api, b.api]);
    // Either grid may run first in a frame; the source keeps moving while echoes arrive.
    for (const order of [
      [a, b],
      [b, a],
    ]) {
      for (let i = 0; i < 50; i += 1) {
        a.moveTo(a.left() + 7);
        const expected = a.left();
        frame(order);
        expect(a.left()).toBe(expected);
        expect(b.left()).toBe(expected);
      }
    }
    await settle(fakes);
    expect(a.writes).toEqual([]);
    expect(b.writes).toHaveLength(100);
  });

  it("T-LK-06 unlink stops following", async () => {
    const fakes = [makeGrid(1000), makeGrid(1000)] as const;
    const unlink = linkScrollX([fakes[0].api, fakes[1].api]);
    unlink();
    fakes[0].moveTo(100);
    await settle(fakes);
    expect(fakes[1].left()).toBe(0);
  });
});
