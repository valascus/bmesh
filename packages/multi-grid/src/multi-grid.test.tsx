import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { createGrid, InMemoryAdapter, type GridApi } from "@hbfs-grid/core";
import { createManualScheduler, type ManualScheduler } from "@hbfs-grid/core/testing";
import { createMatchSet } from "./match-set";
import { MultiGrid } from "./multi-grid";

interface Row {
  id: string;
}
const getRowId = (row: Row): string => row.id;

const drain = async (scheduler: ManualScheduler): Promise<void> => {
  for (let i = 0; i < 5; i += 1) {
    scheduler.tick();
    await Promise.resolve();
    await Promise.resolve();
  }
};

const makeApi = async (ids: readonly string[]): Promise<GridApi<Row>> => {
  const scheduler = createManualScheduler();
  const api = createGrid<Row>({
    adapter: new InMemoryAdapter<Row>({
      rows: ids.map((id) => ({ id })),
      columns: [{ id: "id", field: "id", type: "string" }],
      getRowId,
    }),
    getRowId,
    scheduler,
  });
  api.start();
  await drain(scheduler);
  return api;
};

describe("<MultiGrid>", () => {
  it("renders both children inside a side-by-side container", async () => {
    const left = await makeApi(["L1"]);
    const right = await makeApi(["R1"]);
    const { container } = render(
      <MultiGrid
        grids={[
          { name: "left", api: left },
          { name: "right", api: right },
        ]}
        matchSet={createMatchSet([{ leftIds: ["L1"], rightIds: ["R1"] }])}
      >
        {[<div key="l">left-grid</div>, <div key="r">right-grid</div>]}
      </MultiGrid>,
    );
    const root = container.querySelector(".hbfs-grid-multi-grid") as HTMLElement;
    expect(root).not.toBeNull();
    expect(root.getAttribute("data-hbfs-grid-multi-grid-layout")).toBe("side-by-side");
    expect(root.style.flexDirection).toBe("row");
    expect(root.textContent).toContain("left-grid");
    expect(root.textContent).toContain("right-grid");
  });

  it("uses a column flex direction for the stacked layout", async () => {
    const left = await makeApi(["L1"]);
    const right = await makeApi(["R1"]);
    const { container } = render(
      <MultiGrid
        grids={[
          { name: "left", api: left },
          { name: "right", api: right },
        ]}
        matchSet={createMatchSet([{ leftIds: ["L1"], rightIds: ["R1"] }])}
        layout="stacked"
      >
        {[<div key="l">left</div>, <div key="r">right</div>]}
      </MultiGrid>,
    );
    const root = container.querySelector(".hbfs-grid-multi-grid") as HTMLElement;
    expect(root.getAttribute("data-hbfs-grid-multi-grid-layout")).toBe("stacked");
    expect(root.style.flexDirection).toBe("column");
  });

  it("mounts a coordinator that pairs on interaction and tears down on unmount", async () => {
    const left = await makeApi(["L1"]);
    const right = await makeApi(["R1"]);
    const highlightSpy = vi.spyOn(right, "highlight");

    const { unmount } = render(
      <MultiGrid
        grids={[
          { name: "left", api: left },
          { name: "right", api: right },
        ]}
        matchSet={createMatchSet([{ leftIds: ["L1"], rightIds: ["R1"] }])}
        scrollPartnerIntoView={false}
      >
        {[<div key="l">left</div>, <div key="r">right</div>]}
      </MultiGrid>,
    );

    left._notifyRowClick("L1", { shift: false, ctrl: false, meta: false, alt: false });
    expect(highlightSpy).toHaveBeenCalledWith(["R1"], "hbfs-grid-paired-highlight");

    highlightSpy.mockClear();
    unmount();
    left._notifyRowClick("L1", { shift: false, ctrl: false, meta: false, alt: false });
    expect(highlightSpy).not.toHaveBeenCalled();
  });
});
