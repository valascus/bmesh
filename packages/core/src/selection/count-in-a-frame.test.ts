/** A push is heard at once and applied with the next frame: what lands in between is from before it. */
import { describe, expect, it } from "vitest";
import { open } from "../fetch/soak.harness";
import { materialiseSelection } from "./materialise";
import { toggleGroupSelection } from "./group-selection";
import { scopedSelection } from "./selection-store";

describe("the count of a selection while a push waits for its frame (INV-7)", () => {
  for (const what of ["a select-all", "a ticked group"]) {
    it(`${what}: groups that were asked for before a deletion do not make the count exact`, async () => {
      const g = await open(
        Array.from({ length: 20 }, () => ({})),
        { groupBy: ["region"], select: {} },
        { selection: scopedSelection() },
      );
      const { grid, clock, server } = g;
      if (what === "a select-all") grid.selectAllMatching();
      else toggleGroupSelection(grid, grid.getSnapshot().rows[0]!.rowId, "all");
      expect(grid.getSelectionCount()).toEqual({ value: 20, precision: "exact" });
      grid.invalidate();
      // The request goes out with the frame, is read there, and lands 100 ms later, between two frames.
      await clock.run(16 - (clock.t % 16) + 98);
      const [row] = server.rows.splice(3, 1);
      server.emit([{ kind: "row-delete", rowId: row!.id, row: row!, index: 3 }]);
      expect(grid.getSelectionCount().precision).toBe("approximate");
      const sent = g.log.length;
      await clock.run(3);
      expect(g.log.every((request) => !request.open)).toBe(true); // it has landed
      expect(grid.getSelectionCount()).toEqual({ value: 20, precision: "approximate" });
      const action = materialiseSelection(grid, { limit: 100 });
      await clock.run(3_000);
      const result = await action;
      expect(result.status === "ready" && result.rows.length).toBe(19);
      expect(grid.getSelectionCount()).toEqual({ value: 19, precision: "exact" });
      expect(g.log.length - sent).toBe(2); // the action, and the groups once
      grid.destroy();
    });
  }
});
