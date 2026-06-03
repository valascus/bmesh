import { afterEach, describe, expect, it, vi } from "vitest";
import { createGrid, InMemoryAdapter, type GridApi } from "@hbfs-grid/core";
import { createManualScheduler, type ManualScheduler } from "@hbfs-grid/core/testing";
import { createMatchSet } from "./match-set";
import { createMultiGrid } from "./coordinator";
import type { MultiGridCoordinator } from "./types";

interface Row {
  id: string;
}

const HL = "hbfs-grid-paired-highlight";
const rows = (ids: readonly string[]): Row[] => ids.map((id) => ({ id }));
const getRowId = (row: Row): string => row.id;

// InMemoryAdapter fetches asynchronously; interleave frame ticks with microtask flushes so the
// initial window loads into `rowIdByIndex` before assertions read render tiers.
const drain = async (scheduler: ManualScheduler): Promise<void> => {
  for (let i = 0; i < 5; i += 1) {
    scheduler.tick();
    await Promise.resolve();
    await Promise.resolve();
  }
};

const makeGrid = async (
  ids: readonly string[],
): Promise<{ api: GridApi<Row>; scheduler: ManualScheduler }> => {
  const scheduler = createManualScheduler();
  const api = createGrid<Row>({
    adapter: new InMemoryAdapter<Row>({
      rows: rows(ids),
      columns: [{ id: "id", field: "id", type: "string" }],
      getRowId,
    }),
    getRowId,
    scheduler,
    initialViewport: { containerHeight: 320, rowHeight: 32 },
  });
  api.start();
  await drain(scheduler);
  return { api, scheduler };
};

let coordinator: MultiGridCoordinator | undefined;
afterEach(() => {
  coordinator?.destroy();
  coordinator = undefined;
});

describe("createMultiGrid", () => {
  it("highlights partner rows on the opposite grid when a row is clicked", async () => {
    const left = await makeGrid(["L1", "L2"]);
    const right = await makeGrid(["R1", "R2"]);
    const highlightSpy = vi.spyOn(right.api, "highlight");

    coordinator = createMultiGrid({
      grids: [
        { name: "left", api: left.api },
        { name: "right", api: right.api },
      ],
      matchSet: createMatchSet([{ leftIds: ["L1"], rightIds: ["R1", "R2"] }]),
    });

    left.api._notifyRowClick("L1", { shift: false, ctrl: false, meta: false, alt: false });

    expect(highlightSpy).toHaveBeenCalledWith(["R1", "R2"], HL);
  });

  it("replaces the previous highlight on a new interaction (replace-on-interaction)", async () => {
    const left = await makeGrid(["L1", "L2"]);
    const right = await makeGrid(["R1", "R2"]);
    const clearSpy = vi.spyOn(right.api, "clearHighlight");
    const highlightSpy = vi.spyOn(right.api, "highlight");

    coordinator = createMultiGrid({
      grids: [
        { name: "left", api: left.api },
        { name: "right", api: right.api },
      ],
      matchSet: createMatchSet([
        { leftIds: ["L1"], rightIds: ["R1"] },
        { leftIds: ["L2"], rightIds: ["R2"] },
      ]),
    });

    left.api._notifyRowClick("L1", { shift: false, ctrl: false, meta: false, alt: false });
    left.api._notifyRowClick("L2", { shift: false, ctrl: false, meta: false, alt: false });

    expect(clearSpy).toHaveBeenCalledWith(HL);
    expect(highlightSpy).toHaveBeenLastCalledWith(["R2"], HL);
  });

  it("does not sync real selection (highlight only)", async () => {
    const left = await makeGrid(["L1"]);
    const right = await makeGrid(["R1"]);
    const setSelectionSpy = vi.spyOn(right.api, "setSelection");

    coordinator = createMultiGrid({
      grids: [
        { name: "left", api: left.api },
        { name: "right", api: right.api },
      ],
      matchSet: createMatchSet([{ leftIds: ["L1"], rightIds: ["R1"] }]),
    });

    left.api._notifyRowClick("L1", { shift: false, ctrl: false, meta: false, alt: false });
    expect(setSelectionSpy).not.toHaveBeenCalled();
  });

  it("onPair reports visible vs hidden partner counts by tier", async () => {
    const left = await makeGrid(["L1"]);
    // right grid has only R1 loaded in-window; R2 is an id with no row => unloaded.
    const right = await makeGrid(["R1"]);
    const onPair = vi.fn();

    coordinator = createMultiGrid({
      grids: [
        { name: "left", api: left.api },
        { name: "right", api: right.api },
      ],
      matchSet: createMatchSet([{ leftIds: ["L1"], rightIds: ["R1", "R2"] }]),
      scrollPartnerIntoView: false,
      onPair,
    });

    left.api._notifyRowClick("L1", { shift: false, ctrl: false, meta: false, alt: false });

    const event = onPair.mock.calls[0]?.[0];
    expect(event.visibleCount).toBe(1);
    expect(event.hiddenCount).toBe(1);
    expect(event.partners).toEqual([
      { gridName: "right", rowId: "R1", tier: "in-window" },
      { gridName: "right", rowId: "R2", tier: "unloaded" },
    ]);
  });

  it("destroy() removes every subscription so no listeners remain", async () => {
    const left = await makeGrid(["L1"]);
    const right = await makeGrid(["R1"]);
    const highlightSpy = vi.spyOn(right.api, "highlight");

    const local = createMultiGrid({
      grids: [
        { name: "left", api: left.api },
        { name: "right", api: right.api },
      ],
      matchSet: createMatchSet([{ leftIds: ["L1"], rightIds: ["R1"] }]),
      scrollPartnerIntoView: false,
    });

    local.destroy();
    highlightSpy.mockClear();
    left.api._notifyRowClick("L1", { shift: false, ctrl: false, meta: false, alt: false });

    expect(highlightSpy).not.toHaveBeenCalled();
  });

  it("does not fire onClearPair on a re-pair (replace is silent, not a genuine clear)", async () => {
    const left = await makeGrid(["L1", "L2"]);
    const right = await makeGrid(["R1", "R2"]);
    const onClearPair = vi.fn();

    coordinator = createMultiGrid({
      grids: [
        { name: "left", api: left.api },
        { name: "right", api: right.api },
      ],
      matchSet: createMatchSet([
        { leftIds: ["L1"], rightIds: ["R1"] },
        { leftIds: ["L2"], rightIds: ["R2"] },
      ]),
      scrollPartnerIntoView: false,
      onClearPair,
    });

    left.api._notifyRowClick("L1", { shift: false, ctrl: false, meta: false, alt: false });
    // Re-pair: the internal clear-then-highlight must NOT report a clear mid-update.
    left.api._notifyRowClick("L2", { shift: false, ctrl: false, meta: false, alt: false });
    expect(onClearPair).not.toHaveBeenCalled();

    // A genuine, explicit clear still fires the callback exactly once.
    coordinator.clearPair();
    expect(onClearPair).toHaveBeenCalledTimes(1);
  });

  it("throws when the two grids share a name (byName would collapse to one)", async () => {
    const left = await makeGrid(["L1"]);
    const right = await makeGrid(["R1"]);

    expect(() =>
      createMultiGrid({
        grids: [
          { name: "dup", api: left.api },
          { name: "dup", api: right.api },
        ],
        matchSet: createMatchSet([{ leftIds: ["L1"], rightIds: ["R1"] }]),
      }),
    ).toThrow(/share the name "dup"/);
  });

  it("destroy() clears any outstanding highlight", async () => {
    const left = await makeGrid(["L1"]);
    const right = await makeGrid(["R1"]);
    const clearSpy = vi.spyOn(right.api, "clearHighlight");

    const local = createMultiGrid({
      grids: [
        { name: "left", api: left.api },
        { name: "right", api: right.api },
      ],
      matchSet: createMatchSet([{ leftIds: ["L1"], rightIds: ["R1"] }]),
      scrollPartnerIntoView: false,
    });

    left.api._notifyRowClick("L1", { shift: false, ctrl: false, meta: false, alt: false });
    clearSpy.mockClear();
    local.destroy();

    expect(clearSpy).toHaveBeenCalledWith(HL);
  });
});
