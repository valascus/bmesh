/** What the session knows of a row, on its own; with a grid and a server it is T-ED-13. */
import { describe, expect, it } from "vitest";
import { createRowLedger } from "./row-ledger";

interface Row {
  readonly name: string;
  readonly amount: string;
}

describe("T-ED-13 the ledger of a row", () => {
  it("a read that an older answer disputes leaves the grid as it is (seed 21401005)", () => {
    let row: Row = { name: "Item", amount: "3.00" };
    const ledger = createRowLedger<Row>(
      { getRow: () => row, subscribeRow: () => () => {} },
      (_, a, b) => a === b,
    );
    ledger.follow("r1");
    const before = row;
    const nameSentAt = ledger.tick();
    ledger.answer("r1", { amount: "1.50" }, ledger.tick(), before, "amount");
    row = { ...row, amount: "1.50" }; // the grid has it
    const startedAt = ledger.tick();
    // The save of the name was handled before that of the amount, and answers after it.
    ledger.answer("r1", { name: "Mine", amount: "3.00" }, nameSentAt, before, "name");
    const read = ledger.read(
      "r1",
      { name: "Mine", amount: "1.50" },
      startedAt,
      new Set(["amount"]),
    );
    expect(read.isOpen).toBe(true); // it is read once more
    expect(read.row).toEqual({ name: "Mine", amount: "1.50" });
  });
});
