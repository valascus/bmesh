import { describe, expect, it } from "vitest";
import { createGrid, gridError, ok, type Adapter } from "@bmesh/core";
import { createManualScheduler } from "@bmesh/core/testing";
import { flush, itemAdapter, makeItems, type Item } from "./cell.harness";
import { createEditChannel } from "./edit-channel";

const start = async (adapter: Adapter<Item>) => {
  const scheduler = createManualScheduler();
  const api = createGrid<Item>({ adapter, getRowId: ({ id }) => id, scheduler });
  const settle = async (): Promise<void> => {
    for (let round = 0; round < 30; round += 1) {
      scheduler.tick();
      await flush();
      if (scheduler.pendingFrameCount() === 0) return;
    }
  };
  await settle();
  return { api, settle };
};
const flat = (rows: readonly Item[]) =>
  Promise.resolve(ok({ kind: "flat" as const, rows, totalCount: rows.length }));

describe("the edit channel", () => {
  it("T-ED-11 a frozen adapter and one with private fields work, and `connect` keeps the object", async () => {
    class Server implements Adapter<Item> {
      readonly #rows = makeItems(3);
      readonly columns = plain.columns;
      readonly capabilities = plain.capabilities;
      getRows = () => flat(this.#rows);
      total(): number {
        return this.#rows.length;
      }
    }
    const plain = itemAdapter(() => flat(makeItems(3)));
    for (const adapter of [Object.freeze(plain), new Server(), Object.freeze(new Server())]) {
      const channel = createEditChannel<Item>();
      const connected = channel.connect(adapter);
      expect(channel.connect(adapter)).toBe(connected);
      expect("subscribe" in connected).toBe(true);
      if (adapter instanceof Server) expect((connected as Server).total()).toBe(3);
      const { api } = await start(connected);
      expect(api.getSnapshot().rows).toHaveLength(3);
      expect(channel.isConnected()).toBe(true);
      expect(channel.isLive()).toBe(false);
    }
  });

  it("T-ED-11 stop and start ask for the same with and without the channel", async () => {
    const counts: number[] = [];
    for (const isConnected of [false, true]) {
      let asked = 0;
      const adapter = itemAdapter(() => {
        asked += 1;
        return flat(makeItems(3));
      });
      const channel = createEditChannel<Item>();
      const { api, settle } = await start(isConnected ? channel.connect(adapter) : adapter);
      asked = 0;
      api.stop();
      await settle();
      expect(channel.isConnected()).toBe(false);
      api.start();
      await settle();
      expect(channel.isConnected()).toBe(isConnected);
      counts.push(asked);
    }
    expect(counts[1]).toBe(counts[0]);
  });

  it("T-ED-12 `readRow` takes no other row for the one it asked for", async () => {
    const [first] = makeItems(1);
    const idOf = ({ id }: Item): string => id;
    let rows: readonly Item[] = [first!];
    const channel = createEditChannel<Item>();
    await start(channel.connect(itemAdapter(() => flat(rows))));
    await expect(channel.readRow("r0", idOf)).resolves.toBe(first);
    // An adapter that does not know the filter answers with its first rows.
    await expect(channel.readRow("r9", idOf)).rejects.toEqual(
      gridError("adapter", "Not the row asked for."),
    );
    rows = [];
    await expect(channel.readRow("r9", idOf)).resolves.toBeUndefined();
  });
});
