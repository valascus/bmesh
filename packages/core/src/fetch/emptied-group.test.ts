/** An open group whose loaded subgroups were all said to be empty: nothing of it is on display but itself. */
import { describe, expect, it } from "vitest";
import { encodePathKey } from "../group-tree/path-key";
import { deferredLive } from "../live/deferred-live";
import { open, type Config } from "./soak.harness";

const ways: Record<string, Partial<Config>> = {
  "with a request for its subgroups": {},
  "that came with their children": { inline: true },
  "with cursor pages": { pagination: "cursor", native: false },
};

describe("a group that pushes have emptied", () => {
  for (const [how, config] of Object.entries(ways)) {
    for (const isDeferred of [false, true]) {
      it(`subgroups ${how}${isDeferred ? ", deferred" : ""}: a refresh shows the new ones, and an empty group is not asked for again`, async () => {
        const g = await open(
          [
            { region: "R0", account: "A0" },
            { region: "R0", account: "A1" },
            { region: "R1", account: "A5" },
          ],
          { groupBy: ["region", "account"], ...config },
          isDeferred ? { live: deferredLive() } : {},
        );
        const { grid, clock, server, log } = g;
        grid.toggleGroup(grid.getSnapshot().rows[0]!.rowId);
        await clock.run(1_000);
        expect(g.shown()).toHaveLength(4);
        server.rows = server.rows.filter(({ region }) => region !== "R0");
        server.emit(
          ["A0", "A1"].map((account) => ({
            kind: "group-update" as const,
            pathKey: encodePathKey([
              { field: "region", value: "R0" },
              { field: "account", value: account },
            ]),
            rowCount: 0,
          })),
        );
        await clock.run(1_000);
        if (isDeferred) {
          void grid.applyPending();
          await clock.run(1_000);
        }
        expect(g.shown().some((id) => id.includes("A0") || id.includes("A1"))).toBe(false);
        // Nothing has to be read: what is known is that they are empty.
        const sent = log.length;
        grid.setViewport({ scrollTop: 1 });
        await clock.run(3_000);
        expect(log.length).toBe(sent);

        server.rows.push({ ...server.rows[0]!, id: "new", region: "R0", account: "A2", pos: 9 });
        void grid.refresh();
        await clock.run(3_000);
        expect(g.problems()).toEqual([]);
        expect(g.shown().filter((id) => id.includes("A2"))).toHaveLength(1);
        expect(log.slice(sent).every(({ reason }) => reason !== undefined)).toBe(true);
        const after = log.length;
        await clock.run(5_000);
        expect(log.length).toBe(after);
        grid.destroy();
      });
    }
  }

  it("a whole block of groups without a place between others: a refresh reads it, once", async () => {
    const pad = (i: number): string => `R${String(i).padStart(2, "0")}`;
    const g = await open(
      Array.from({ length: 30 }, (_, i) => ({ region: pad(i) })),
      { groupBy: ["region"], maxPage: 10 },
    );
    const { grid, clock, server, log } = g;
    await g.scroll(18);
    await g.scroll(0);
    expect(grid.getSnapshot().queryState.kind).toBe("success");
    const gone = (region: string): boolean => region >= "R10" && region < "R20";
    server.rows = server.rows.filter(({ region }) => !gone(region));
    server.emit(
      Array.from({ length: 10 }, (_, i) => ({
        kind: "group-update" as const,
        pathKey: encodePathKey([{ field: "region", value: pad(10 + i) }]),
        rowCount: 0,
      })),
    );
    await clock.run(1_000);
    // They have rows again, and only a refresh can tell.
    for (let i = 10; i < 20; i += 1) {
      server.rows.push({ ...server.rows[0]!, id: `new${i}`, region: pad(i), pos: 100 + i });
    }
    const sent = log.length;
    void grid.refresh();
    await clock.run(3_000);
    expect(g.problems()).toEqual([]);
    expect(g.shown()[10]).toContain("R10");
    expect(log.length - sent).toBeLessThanOrEqual(3);
    const after = log.length;
    await g.scroll(12);
    await g.scroll(0);
    expect(g.problems()).toEqual([]);
    expect(new Set(log.slice(sent).map(({ range }) => JSON.stringify(range))).size).toBe(
      log.length - sent,
    );
    expect(log.length - after).toBeLessThanOrEqual(1);
    grid.destroy();
  });
});

/** Section 4 of the plan: at most 10 requests for a refresh. */
describe("what a refresh costs when 990 of 1,000 closed groups were emptied", () => {
  const pad = (i: number): string => `R${String(i).padStart(4, "0")}`;
  for (const how of ["refresh", "invalidate"] as const) {
    // A server can keep an entry that says "nothing here": the list stays as long as it was.
    for (const keepsEntries of [false, true]) {
      for (const comesBack of [false, true]) {
        it(`${how}, ${keepsEntries ? "the server keeps their entries" : "the server drops them"}${comesBack ? ", one has a row again" : ""}`, async () => {
          const g = await open(
            Array.from({ length: 1_000 }, (_, i) => ({ region: pad(i) })),
            { groupBy: ["region"], maxPage: 10, maxBlocks: 100 },
          );
          const { grid, clock, server, log } = g;
          if (keepsEntries) {
            const real = server.groups.bind(server);
            server.groups = (...args) => {
              const found = new Map(real(...args).map((group) => [group.key, group]));
              const field = "region" as const;
              return Array.from({ length: 1_000 }, (_, i) => {
                const key = pad(i);
                return found.get(key) ?? { key, field, members: [], path: [{ field, key }] };
              });
            };
          }
          for (let i = 0; i < 1_000; i += 8) await g.scroll(i);
          await g.scroll(0);
          const isGone = (i: number): boolean => i >= 5 && i < 995;
          const [home] = server.rows;
          server.rows = server.rows.filter((_, i) => !isGone(i));
          server.emit(
            Array.from({ length: 990 }, (_, i) => ({
              kind: "group-update" as const,
              pathKey: encodePathKey([{ field: "region", value: pad(5 + i) }]),
              rowCount: 0,
            })),
          );
          await clock.run(1_000);
          expect(g.shown()).toHaveLength(10);
          if (comesBack) server.rows.push({ ...home!, id: "back", region: pad(25), pos: 5.5 });
          const sent = log.length;
          if (how === "refresh") void grid.refresh();
          else grid.invalidate();
          await clock.run(10_000);
          expect(g.shown()).toHaveLength(comesBack ? 11 : 10);
          if (!keepsEntries) expect(g.problems()).toEqual([]);
          // Without one that came back the counts tell that nothing is missing.
          expect(log.length - sent).toBeLessThanOrEqual(comesBack ? 6 : 2);
          grid.destroy();
        });
      }
    }
  }
});
