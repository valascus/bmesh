/** T-EX-16: 100,000 rows, sorted, grouped, and ticked. `BMESH_PAUSES=1` prints the longest pause. */
import { expect, it } from "vitest";
import { exportServer, gridOn, itemsOf } from "./export-server.harness";

it.each(["all", "grouped", "ticked"] as const)(
  "T-EX-16 100,000 rows: %s",
  async (kind) => {
    const rows = itemsOf(100_000);
    const { grid, drain } = await gridOn(exportServer(rows), {}, 1_000);
    if (kind === "grouped") grid.setGroupBy([{ field: "ccy" }]);
    if (kind !== "all") grid.setSort([{ field: "payee", direction: "desc" }]);
    await drain();
    if (kind === "ticked") grid.selectRows(rows.slice(0, 20_000).map(({ id }) => id));
    let last = performance.now();
    let longest = 0;
    const timer = setInterval(() => {
      longest = Math.max(longest, performance.now() - last);
      last = performance.now();
    }, 0);
    const from = performance.now();
    const answer = await grid.exportData({
      format: "csv",
      scope: kind === "ticked" ? "selection" : "all-filtered",
    });
    clearInterval(timer);
    if (!answer.ok) throw new Error(answer.error.message);
    const lines = (answer.value.content as string).split("\r\n").slice(1);
    const count = kind === "ticked" ? 20_000 : 100_000;
    expect([answer.value.rowCount, lines.length, new Set(lines).size]).toEqual([
      count,
      count,
      count,
    ]);
    if (process.env.BMESH_PAUSES)
      process.stderr.write(
        `PAUSE ${kind} ${Math.round(longest)} ms of ${Math.round(performance.now() - from)} ms\n`,
      );
  },
  120_000,
);
