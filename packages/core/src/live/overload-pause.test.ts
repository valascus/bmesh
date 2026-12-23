/** T-LV-70: live changes go on after the pause that follows too many of them, also in a tab without frames. */
import { describe, expect, it } from "vitest";
import type { PatchObserver } from "./patch";
import { createGrid } from "../grid/create-grid";
import type { GridApi } from "../grid/grid-api";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { createManualScheduler } from "../testing";

interface Row {
  id: string;
  v: number;
}
const run = async (meanwhile: (grid: GridApi<Row>) => void) => {
  const manual = createManualScheduler();
  let now = 0;
  const scheduler = { ...manual, now: () => now };
  const inner = new InMemoryAdapter<Row>({
    rows: Array.from({ length: 6 }, (_, i) => ({ id: `r${i}`, v: 0 })),
    columns: [{ id: "v", field: "v", type: "number" }],
    getRowId: ({ id }) => id,
  });
  let observer!: PatchObserver<Row>;
  const grid = createGrid<Row>({
    adapter: {
      capabilities: inner.capabilities,
      columns: inner.columns!,
      getRows: (query) => inner.getRows(query),
      subscribe: (own) => ((observer = own), () => {}),
    },
    getRowId: ({ id }) => id,
    scheduler,
  });
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 12; i += 1) {
      manual.tick();
      await new Promise<void>((resolve) => void setImmediate(resolve));
    }
  };
  const patch = (rowId: string, value: number): void =>
    observer.onPatches!([{ kind: "cell-update", rowId, field: "v", value, previousValue: 0 }]);
  await settle();
  // The tab is in the background: no frames. A second patch comes more than a second after the first.
  patch("r1", 1);
  now += 1_500;
  patch("r2", 1);
  meanwhile(grid); // before the next frame
  await settle(); // the tab is back
  patch("r1", 42);
  now += 16;
  await settle();
  const first = grid.getRow("r1")!.v;
  patch("r4", 43);
  now += 16;
  await settle();
  const second = grid.getRow("r4")!.v;
  grid.stop();
  grid.start();
  await settle();
  patch("r5", 44);
  now += 16;
  await settle();
  return [first, second, grid.getRow("r5")!.v];
};

describe("T-LV-70 live changes after the pause", () => {
  it.each<[string, (grid: GridApi<Row>) => void]>([
    ["nothing", () => {}],
    ["a sort", (grid) => grid.setSort([{ field: "v", direction: "desc" }])],
    ["a refresh", (grid) => grid.refresh({ mode: "reset" })],
    ["stop and start", (grid) => (grid.stop(), grid.start())],
  ])("show when %s came before the next frame", async (_name, meanwhile) => {
    expect(await run(meanwhile)).toEqual([42, 43, 44]);
  });
});
