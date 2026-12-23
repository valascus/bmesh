/** A change that waits for the next frame, and a request that goes out in that same frame. */
import { describe, expect, it } from "vitest";
import { open } from "../fetch/soak.harness";
import { encodePathKey } from "../group-tree/path-key";

describe("a change that was heard before the request was sent", () => {
  it("does not take back the newer count of a group in its answer (soak seed 30000100)", async () => {
    const g = await open(
      Array.from({ length: 12 }, (_, i) => ({ region: i < 7 ? "R0" : "R1" })),
      { groupBy: ["region"], maxPage: 500 },
    );
    const count = (): unknown => {
      const [first] = g.grid.getSnapshot().rows;
      return first?.kind === "group" ? first.group.rowCount : undefined;
    };
    expect(count()).toBe(7);
    // The user refreshes, and in the same frame a push comes with the count from before the last row.
    g.grid.refresh({ mode: "revalidate" });
    const pathKey = encodePathKey([{ field: "region", value: "R0" }]);
    g.server.emit([{ kind: "group-update", pathKey, rowCount: 6 }]);
    await g.clock.run(5_000);
    expect(count()).toBe(7);
    g.grid.destroy();
  });
});
