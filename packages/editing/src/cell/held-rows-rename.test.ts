/** T-ED-33: rows that get another id while rows are held, as in apps that make ids of their own at first. */
import { describe, expect, it } from "vitest";
import { mountHeld, type Mounted, type Row } from "./held-rows.harness";
import { internalOf } from "../internal-api";

/** The server gives the row another id, and says so. */
const rename = async (h: Mounted, id: string, next: string): Promise<void> => {
  const previousRow = h.server.row(id)!;
  const row: Row = { ...previousRow, id: next };
  const rows = h.server.all() as Row[];
  rows[rows.indexOf(previousRow)] = row;
  h.channel.push([{ kind: "row-update", rowId: id, row, previousRow }]);
  await h.settle();
};
const mount = (): Promise<Mounted> => mountHeld({ rows: 40, live: true, block: 5, shown: 6 });
const listed = (h: Mounted, ...ids: string[]): string[] => {
  const rows = internalOf(h.api)._displayRows();
  return Array.from({ length: rows.size() }, (_, i) => rows.rowAt(i)).flatMap((row) =>
    row?.kind === "data" && ids.includes(row.rowId) ? [row.rowId] : [],
  );
};

describe("a row that gets another id while rows are held", () => {
  it("T-ED-33 (F04) the held row itself: it stays in its place under its new id, and is there once", async () => {
    const h = await mount();
    await h.save("k2", "rank", "8.5");
    expect(h.screen()).toEqual(["k0", "k1", "k2", "k3", "k4", "k5"]);
    h.server.log.length = 0;
    await rename(h, "k2", "k2000");
    expect(h.screen()).toEqual(["k0", "k1", "k2000", "k3", "k4", "k5"]);
    expect(h.server.log.map(({ offset }) => offset)).toEqual([0]);
    await h.scroll(5);
    expect(listed(h, "k2", "k2000")).toEqual(["k2000"]);
    // More rows had to load: it is where the server has it.
    await h.scroll(20);
    await h.scroll(4);
    expect(h.screen()).toEqual(h.wanted());
  });

  it("T-ED-33 (F03) a row whose save is on its way: in its place until the answer, then under its new id", async () => {
    const h = await mount();
    await h.save("k2", "rank", "8.5", true);
    h.server.change("k2", { rank: "8.5" });
    await rename(h, "k2", "k2000");
    expect(listed(h, "k2", "k2000")).toEqual(["k2"]);
    expect(h.screen()[2]).toBe("k2");
    h.saves.get("k2")!.ok();
    await h.settle();
    expect(listed(h, "k2", "k2000")).toHaveLength(1);
    await h.scroll(20);
    await h.scroll(4);
    expect(h.screen()).toEqual(h.wanted());
  });

  it("T-ED-33 (F03) an open editor: another read brings the new id, and the editor and its text stay", async () => {
    const h = await mount();
    expect(h.open("k2", "note", "half a wo")).toBe(true);
    await rename(h, "k2", "k2000");
    h.server.change("k900", { rank: "1.5" });
    await h.settle();
    expect(h.session.getView().editor?.rowId).toBe("k2");
    expect(h.session.getDraft()).toBe("half a wo");
    expect(listed(h, "k2", "k2000")).toEqual(["k2"]);
    h.session.cancel();
    await h.settle();
    expect(listed(h, "k2", "k2000")).toEqual(["k2000"]);
    expect(h.screen()).toEqual(h.wanted());
  });
});
