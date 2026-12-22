/** Third review of P12 cell mode: what an export or an action takes. A failing test is a finding. */
import { describe, expect, it } from "vitest";
import { mountCells } from "./cell.harness";

describe("R3 what `getEditing()` tells an app before an export or an action", () => {
  it.each([false, true])(
    "R3-16 a saved value that the grid does not have yet (grouped %s, the read after it fails)",
    async (grouped) => {
      const h = await mountCells({ rows: 3 });
      if (grouped) {
        h.api.setGroupBy([{ field: "status" }] as never);
        h.api.expandAllGroups();
        await h.settle();
      }
      h.edit("r1", "amount", "50");
      void h.session.commit("enter");
      h.failReads = true;
      h.saves[0]!.answer(h.saves[0]!.handle());
      await h.settle();
      const marks = h.session.getView().marks.map(({ phase, text }) => ({ phase, text }));
      const told = h.session.getEditing().length > 0;
      const row = h.api.getRow("r1")?.amount;
      const file = await h.api.exportData({ format: "csv", scope: "loaded" } as never);
      console.info("R3-16", JSON.stringify({ grouped, marks, told, row, file }));
      expect(told || row === "50").toBe(true);
    },
  );
});
