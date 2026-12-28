/** What an export and a copy have when the server, the data or the values are difficult (review of P8-d1). */
import { describe, expect, it } from "vitest";
import type { Adapter } from "../adapter/adapter";
import type { ColumnDef } from "../columns/column-def";
import type { GridApi } from "../grid/grid-api";
import { deferredLive } from "../live/deferred-live";
import { querySurface } from "../query/query-surface";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { computeColumns } from "../in-memory-adapter/compute-columns";
import { pastedCell, splitCopied } from "./copied-text";
import { exportServer, gridOn, itemColumns, itemsOf, type Item } from "./export-server.harness";
import { readCells } from "./read-cells";

/** RFC 4180, by the reviewer: a line end after the last record ends it, and is no record of its own. */
const read = (text: string, delimiter = ","): string[][] => {
  const records: string[][] = [];
  let record: string[] = [];
  let i = 0;
  while (i < text.length) {
    let cell = "";
    if (text[i] === '"') {
      i += 1;
      for (;;) {
        if (i >= text.length) throw new Error("open quote");
        if (text[i] === '"' && text[i + 1] === '"') {
          cell += '"';
          i += 2;
        } else if (text[i] === '"') {
          i += 1;
          break;
        } else cell += text[i++];
      }
    } else while (i < text.length && !`${delimiter}\r\n`.includes(text[i]!)) cell += text[i++];
    record.push(cell);
    if (text[i] === delimiter) {
      i += 1;
      if (i === text.length) record.push("");
      continue;
    }
    if (i < text.length && text[i] !== "\r" && text[i] !== "\n") throw new Error(`junk at ${i}`);
    i += text.startsWith("\r\n", i) ? 2 : 1;
    records.push(record);
    record = [];
  }
  if (record.length > 0) records.push(record);
  return records;
};
const file = async (
  grid: GridApi<Item>,
  more: Partial<Parameters<GridApi<Item>["exportData"]>[0]> = {},
) => {
  const answer = await grid.exportData({ format: "csv", ...more });
  if (!answer.ok) throw new Error(`${answer.error.kind}: ${answer.error.message}`);
  if (answer.value.kind !== "download") throw new Error("a job");
  return {
    ...answer.value,
    table: read(answer.value.content as string, more.csv?.delimiter).slice(1),
  };
};
const ids = (table: string[][]) => table.map(([id]) => id);

describe("T-EX-11 order", () => {
  it("ticked rows keep the sort of the view when the server caps its pages below the block", async () => {
    const server = exportServer(itemsOf(300), { capabilities: { maxPageSize: 100 } });
    const { grid, drain } = await gridOn(server, {}, 1_000);
    grid.setSort([{ field: "id", direction: "asc" }]);
    await drain();
    const ticked = itemsOf(300)
      .map(({ id }) => id)
      .slice(0, 250)
      .reverse();
    grid.selectRows(ticked);
    const { table } = await file(grid, { scope: "selection" });
    expect(table).toHaveLength(250);
    expect(ids(table)).toEqual([...ticked].sort());
  });
});

describe("T-EX-12 one moment", () => {
  it("copy: a transfer between a loaded row and one that is not loaded", async () => {
    let grid!: GridApi<Item>;
    let armed = false;
    const server = exportServer(itemsOf(3_000), {
      afterRead() {
        if (!armed) return;
        armed = false;
        server.update("r1", "amount", "0.00");
        server.update("r1500", "amount", "9999.00");
      },
    });
    const made = await gridOn(server);
    grid = made.grid;
    grid.setViewport({ scrollTop: 32 * 2_800 });
    await made.drain();
    const loaded = grid.getSnapshot().rows.flatMap((r) => (r.kind === "data" ? [r.rowId] : []));
    expect(grid.getRow("r1")).toBeDefined();
    expect(grid.getRow("r1500")).toBeUndefined();
    armed = true;
    server.requests.length = 0;
    const result = await readCells(grid, {
      anchor: { rowId: "r1", columnId: "id" },
      focus: { rowId: loaded.at(-1)!, columnId: "amount" },
    });
    await made.drain();
    if (result.status !== "ready") throw new Error(JSON.stringify(result));
    const amounts = new Map(splitCopied(result.text).map((c) => [c[0], pastedCell(c[2]!)]));
    const pair = [amounts.get("r1"), amounts.get("r1500")];
    // Both of before, or both of after.
    expect([
      ["-1001.01", "2500.00"],
      ["0.00", "9999.00"],
    ]).toContainEqual(pair);
    expect(result.newerThanScreen).toBeUndefined();
  });

  it("deferred live: a transfer while it reads", async () => {
    const server = exportServer(itemsOf(300), {
      afterRead(n) {
        if (n !== 1) return;
        server.update("r1", "amount", "0.00");
        server.update("r299", "amount", "-2300.00");
      },
    });
    const { grid } = await gridOn(server, { live: deferredLive() });
    const { table, newerThanScreen } = await file(grid);
    expect(table.map((r) => r[2])).toEqual(server.rows().map((r) => r.amount));
    expect(newerThanScreen).toBe(true);
  });

  it("a row that is deleted and comes back with another amount", async () => {
    const server = exportServer(itemsOf(300), {
      afterRead(n) {
        if (n !== 1) return;
        const [first, ...rest] = server.rows();
        server.set(rest);
        server.tell([{ kind: "row-delete", rowId: first!.id, row: first!, index: 0 }]);
        const back = { ...first!, amount: "7.00" };
        server.set([back, ...rest]);
        server.tell([{ kind: "row-insert", rowId: back.id, row: back, index: 0 } as never]);
      },
    });
    const { grid } = await gridOn(server);
    const { table } = await file(grid);
    expect(table.map((r) => r[2])).toEqual(server.rows().map((r) => r.amount));
  });

  it("two exports at once, and one given up, do not touch each other", async () => {
    const { grid } = await gridOn(exportServer(itemsOf(500)));
    const abort = new AbortController();
    const all = [
      file(grid),
      file(grid, { signal: abort.signal }).catch(String),
      file(grid, { columns: ["id"] }),
    ];
    await Promise.resolve();
    abort.abort();
    const [a, b, c] = (await Promise.all(all)) as [
      { table: string[][] },
      string,
      { table: string[][] },
    ];
    expect([a.table.length, b, c.table.length]).toEqual([
      500,
      "Error: aborted: The export was aborted.",
      500,
    ]);
  });

  it("a changed amount that comes as a whole row (as saves do) is read again, as the docs say", async () => {
    const server = exportServer(itemsOf(300), {
      afterRead(n) {
        if (n % 3 !== 1) return; // once for each time that all is read
        const previousRow = server.rows()[1]!;
        const row = { ...previousRow, amount: `${n}.00` };
        server.set(server.rows().map((r) => (r.id === row.id ? row : r)));
        server.tell([{ kind: "row-update", rowId: row.id, row, previousRow }]);
      },
    });
    const { grid } = await gridOn(server);
    expect((await file(grid)).rowCount).toBe(300);
  });

  it("a value that changes again while it is read again", async () => {
    const server = exportServer(itemsOf(300), {
      afterRead(n) {
        // While the blocks are read, and in each of the two rounds after them.
        if (n === 1 || n === 4 || n === 5) server.update("r1", "amount", `${n}.00`);
      },
    });
    const { grid } = await gridOn(server);
    const { table } = await file(grid);
    expect(table[1]![2]).toBe("5.00");
    expect(server.requests).toHaveLength(6);
  });

  it("copy: fails when a changed value cannot be read again, and reads until none changes", async () => {
    let failing = true;
    let changes = 0;
    const server = exportServer(itemsOf(3_000), {
      afterRead(_, op) {
        if (op === "export" && (changes += 1) <= 2)
          server.update("r1500", "amount", `${changes}.00`);
      },
    });
    const adapter: Adapter<Item> = {
      ...server.adapter,
      async getRows(query, ctx) {
        const answer = await server.adapter.getRows(query, ctx);
        const isAgain =
          changes > 1 && query.filter?.kind === "id-in" && query.filter.ids[0] === "r1500";
        return isAgain && failing
          ? { ok: false, error: { kind: "network", message: "Gone.", retryable: true } }
          : answer;
      },
    };
    const { grid, drain } = await gridOn({ adapter });
    grid.setViewport({ scrollTop: 32 * 2_800 });
    await drain();
    const range = {
      anchor: { rowId: "r1", columnId: "id" },
      focus: { rowId: grid.getLoadedRowIds().at(-1)!, columnId: "amount" },
    };
    expect(await readCells(grid, range)).toMatchObject({
      status: "error",
      error: { message: "Gone." },
    });
    failing = false;
    changes = 0;
    const result = await readCells(grid, range);
    if (result.status !== "ready") throw new Error(result.status);
    expect(splitCopied(result.text)[1_499]![2]).toBe("2.00");
  });

  it("copy: fails when a value does not stop changing, or a row of it is deleted", async () => {
    for (const change of ["update", "delete"] as const) {
      let n = 0;
      const server = exportServer(itemsOf(3_000), {
        afterRead(_, op) {
          if (op !== "export") return;
          n += 1;
          if (change === "update") return server.update("r1500", "amount", `${n}.00`);
          const [row] = server.rows().splice(1_500 - n, 1);
          server.tell([{ kind: "row-delete", rowId: row!.id, row: row!, index: 1_500 - n }]);
        },
      });
      const { grid, drain } = await gridOn(server);
      grid.setViewport({ scrollTop: 32 * 2_800 });
      await drain();
      const result = await readCells(grid, {
        anchor: { rowId: "r1", columnId: "id" },
        focus: { rowId: grid.getLoadedRowIds().at(-1)!, columnId: "amount" },
      });
      expect(result, change).toMatchObject({
        status: "error",
        error: { message: "The rows changed meanwhile." },
      });
    }
  });

  it("copy: rows of before the waiting changes are not mixed with rows of after them", async () => {
    const server = exportServer(itemsOf(3_000));
    const { grid, drain } = await gridOn(server, { live: deferredLive() });
    grid.setViewport({ scrollTop: 32 * 2_800 });
    await drain();
    server.update("r1", "amount", "0.00");
    server.update("r1500", "amount", "9999.00");
    await drain();
    const result = await readCells(grid, {
      anchor: { rowId: "r1", columnId: "amount" },
      focus: { rowId: grid.getLoadedRowIds().at(-1)!, columnId: "amount" },
    });
    if (result.status !== "ready") throw new Error(result.status);
    const lines = result.text.split("\r\n");
    expect([lines[0], lines[1_499], result.newerThanScreen]).toEqual(["0.00", "9999.00", true]);
    expect(grid.getRow("r1")!.amount).toBe("-1001.01");
  });

  it("says when the last answer came: a push that comes after the last block leaves a file of two moments", async () => {
    const server = exportServer(itemsOf(300), {
      afterRead(n) {
        if (n !== 1) return;
        const now: Record<string, string> = { r1: "0.00", r299: "-2300.00" };
        server.set(server.rows().map((r) => ({ ...r, amount: now[r.id] ?? r.amount })));
      },
    });
    const { grid } = await gridOn(server);
    const from = Date.now();
    const { table, readAt } = await file(grid);
    expect([table[1]![2], table[299]![2]]).toEqual(["-1001.01", "-2300.00"]);
    expect(readAt).toBeGreaterThanOrEqual(from);
    expect(readAt).toBeLessThanOrEqual(Date.now());
  });
});

describe("T-EX-13 a server without exact counts", () => {
  for (const totalCount of ["none", "estimate"] as const) {
    it(`that caps its pages without saying so (${totalCount})`, async () => {
      const server = exportServer(itemsOf(730), { capabilities: { totalCount } as never });
      const adapter: Adapter<Item> = {
        ...server.adapter,
        async getRows(q, ctx) {
          const range =
            q.range.kind === "offset"
              ? { ...q.range, limit: Math.min(q.range.limit, 37) }
              : q.range;
          const a = await server.adapter.getRows({ ...q, range }, ctx);
          if (!a.ok) return a;
          const { totalCount: _drop, ...value } = a.value as { totalCount?: number };
          return {
            ok: true,
            value: (totalCount === "none" ? value : { ...value, totalCount: 500 }) as never,
          };
        },
      };
      const { grid } = await gridOn({ adapter });
      expect((await file(grid)).table).toHaveLength(730);
    });
  }
});

describe("T-EX-14 columns", () => {
  it("computed", async () => {
    const inner = new InMemoryAdapter<Item>({
      rows: itemsOf(3),
      columns: itemColumns,
      getRowId: (r) => r.id,
      computedColumns: computeColumns((_c, r) => `${r.id}!`),
    });
    const { grid } = await gridOn(
      { adapter: inner },
      {
        querySurface: querySurface({
          computedColumns: [{ id: "twice", expression: "x", dataType: "string" }],
        }),
      },
    );
    const { visibleMain } = grid.getSnapshot().columnLayout;
    expect(visibleMain.map((c) => c.id)).toContain("twice");
    const { columnIds, table } = await file(grid);
    expect(columnIds).toContain("twice");
    expect(table[1]!.at(-1)).toBe("r1!");
  });

  it("copy: a column with only a copyValue is not dropped without a word", async () => {
    const columns: ColumnDef<Item>[] = [
      ...itemColumns,
      { id: "variance", type: "custom", header: "Variance", copyValue: (r) => r.amount },
    ];
    const { grid } = await gridOn(exportServer(itemsOf(2), { columns }));
    const copied = await readCells(grid, {
      anchor: { rowId: "r0", columnId: "id" },
      focus: { rowId: "r0", columnId: "variance" },
    });
    // The six columns of the items, the one of the actions as an empty cell, and this one.
    expect(copied.status === "ready" && splitCopied(copied.text)[0]!.slice(5)).toEqual([
      "2026-01-01",
      "",
      "1000.00",
    ]);
  });
});

describe("T-EX-15 the text of a file", () => {
  it("has a record for each row, also when its only cell is empty", async () => {
    const rows = itemsOf(3).map((r, i) => ({ ...r, payee: ["a", "b", ""][i]! }));
    const { grid } = await gridOn(exportServer(rows));
    const { table, rowCount } = await file(grid, { columns: ["payee"] });
    expect(table).toHaveLength(rowCount);
  });

  it("values: 30 digits, exponents, zeros, minus signs, separators, marks", async () => {
    const amounts = [
      "123456789012345678901234567890.12",
      "-1e-7",
      "-0.00",
      "\u22125.00",
      "1 234,50",
      "-1000",
      "5.000",
      "",
    ];
    const texts = ["\uFEFFx", "\u200F=1", "\uD800", "a;=1+1", "\n=1", "true", " =1", "\uFF1D1+1"];
    const rows = itemsOf(8).map((r, i) => ({ ...r, amount: amounts[i]!, payee: texts[i]! }));
    const { grid } = await gridOn(exportServer(rows));
    const { table } = await file(grid);
    expect(table.map((r) => r[2])).toEqual(amounts);
    expect(table.map((r) => r[1])).toEqual(texts);
  });

  it("a formatted amount has the minus that a sheet reads, not that of the screen", async () => {
    const rows = itemsOf(1).map((r) => ({ ...r, amount: "-5" }));
    const columns = itemColumns.map((c) =>
      c.id === "amount" ? { ...c, currency: "GBP" } : c,
    ) as ColumnDef<Item>[];
    const { grid } = await gridOn(exportServer(rows, { columns }));
    expect(grid.getFormattedCellValue(rows[0]!.id, "amount")).toBe("\u2212£5.00");
    const { table } = await file(grid, { values: "formatted" });
    expect(table[0]![2]).toBe("-£5.00");
  });

  it("formatted amounts are never guarded", async () => {
    const rows = itemsOf(2);
    const columns = itemColumns.map((c) =>
      c.id === "amount"
        ? { ...c, currency: "CHF" }
        : c.id === "booked"
          ? { ...c, type: "string" }
          : c,
    ) as ColumnDef<Item>[];
    const { grid } = await gridOn(exportServer(rows, { columns }));
    const { table } = await file(grid, { values: "formatted" });
    expect(table[1]![2]).not.toMatch(/^'/);
  });

  it("a server export of ticked rows does not get the params that hide them", async () => {
    const server = exportServer(itemsOf(9), {
      capabilities: { exportFormats: ["csv"], params: true } as never,
    });
    const asked: { params?: unknown; filter?: unknown }[] = [];
    const exportRows = async (request: never) => (
      asked.push(request),
      { ok: true as const, value: "" }
    );
    const { grid } = await gridOn(
      { adapter: { ...server.adapter, exportRows } as never },
      { querySurface: querySurface({ params: { hideMatched: true } }) },
    );
    grid.selectRows(["r1"]);
    const answer = await grid.exportData({ format: "csv", scope: "selection" });
    expect(answer.ok).toBe(true);
    expect(asked[0]!.params).toBeUndefined();
  });

  it("a server export is told how the file is to be written", async () => {
    const server = exportServer(itemsOf(9), { capabilities: { exportFormats: ["csv"] } });
    const asked: { csv?: unknown }[] = [];
    const exportRows = async (request: never) => (
      asked.push(request),
      { ok: true as const, value: "" }
    );
    const { grid } = await gridOn({ adapter: { ...server.adapter, exportRows } as never });
    const csv = { delimiter: ";", bom: true } as const;
    await grid.exportData({ format: "csv", csv });
    await grid.exportData({ format: "csv" });
    expect(asked.map((request) => request.csv)).toEqual([csv, undefined]);
    // The in-memory adapter does as it is told, also without the option of the grid.
    const { grid: plain } = await gridOn(
      { adapter: server.inner },
      { exporter: undefined as never },
    );
    const answer = await plain.exportData({ format: "csv", csv: { delimiter: ";" } });
    expect(answer.ok && String(answer.value.content).split("\r\n")[0]).toContain("Reference;Payee");
  });

  it("text in a custom column that a sheet reads as a sum", async () => {
    const columns: ColumnDef<Item>[] = [{ id: "ref", type: "custom", field: "payee" }];
    const rows = itemsOf(3).map((r, i) => ({ ...r, payee: ["-2+3", "+351912345678", "-1-2"][i]! }));
    const { grid } = await gridOn(exportServer(rows, { columns }));
    const { table } = await file(grid);
    expect(table.map(([c]) => c)).toEqual(["'-2+3", "'+351912345678", "'-1-2"]);
  });
});
