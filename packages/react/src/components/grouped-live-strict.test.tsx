// @vitest-environment happy-dom
/** T-LV-122: live changes of a grouped view in React, in StrictMode, where the grid is stopped and started again. */
import { act, cleanup, render } from "@testing-library/react";
import type { GridApi } from "@bmesh/core";
import { StrictMode } from "react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import {
  adapterOn,
  Clock,
  prng,
  ROW,
  Server,
  VISIBLE,
  type Config,
  type Item,
  type Req,
} from "../../../core/src/fetch/soak.harness";
import { useGridApi } from "../hooks/use-grid-api";
import { BMesh } from "./bmesh";
import { stubLayout } from "./soak.harness";

afterEach(cleanup);
beforeAll(() => void stubLayout());
beforeAll(() => vi.stubGlobal("CSS", { escape: (value: string) => value }));

const config: Config = {
  pagination: "offset",
  groupBy: ["region"],
  count: "exact",
  native: true,
  inline: false,
  shared: false,
  blockSize: 10,
  maxBlocks: 40,
  rows: 12,
  regions: 2,
  accounts: 1,
  faults: false,
};
const net = {
  delay: () => 60,
  fate: () => "ok" as const,
  lateRead: () => false,
  honoursAbort: () => true,
};

it("T-LV-122 StrictMode: one read a second, one after the last change, and none for a value that is not used", async () => {
  const clock = new Clock();
  const server = new Server(prng(3));
  server.seed(config.rows, config.regions, config.accounts);
  const log: Req[] = [];
  const adapter = adapterOn(server, config, clock, net, log);
  let api!: GridApi<Item>;
  const App = () => {
    api = useGridApi<Item>({
      adapter,
      getRowId: (r: Item) => r.id,
      scheduler: clock,
      rowHeight: ROW,
      initialViewport: { containerHeight: ROW * VISIBLE, rowHeight: ROW },
      initialState: { groupBy: [{ field: "region" }], expansionDefaults: ["expanded"] } as never,
    } as never);
    return <BMesh api={api} />;
  };
  const view = render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
  const run = (ms: number): Promise<void> => act(() => clock.run(ms));
  await run(3_000);
  expect(server.observers.size).toBe(1);
  const change = (next: Partial<Item>): void => {
    const previousRow = server.rows[0]!;
    const row = { ...previousRow, ...next };
    server.rows = [row, ...server.rows.slice(1)];
    act(() => server.emit([{ kind: "row-update", rowId: row.id, row, previousRow }]));
  };
  const reads = (): number[] => log.filter(({ path }) => path === "").map(({ at }) => at);
  log.length = 0;
  for (let v = 1; v <= 10; v += 1) {
    change({ v });
    await run(100);
  }
  expect(log).toEqual([]);
  expect(view.container.textContent).toContain("10");
  let last = 0;
  for (let i = 0; i < 25; i += 1) {
    last = clock.t;
    change({ region: `R000${i % 2}` });
    await run(100);
  }
  await run(5_000);
  const at = reads();
  expect(at.length).toBeLessThanOrEqual(4);
  expect(at.at(-1)!).toBeGreaterThanOrEqual(last);
  for (const [i, t] of at.entries())
    if (i > 0) expect(t - at[i - 1]!).toBeGreaterThanOrEqual(1_000);
  for (const row of api.getSnapshot().rows) {
    if (row.kind !== "group") continue;
    const own = server.rows.filter((r) => r.region === row.group.key).length;
    expect(row.group.rowCount).toBe(own);
  }
});
