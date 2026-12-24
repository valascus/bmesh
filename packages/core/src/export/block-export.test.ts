import { afterEach, describe, expect, it, vi } from "vitest";
import type { ColumnDef } from "../columns/column-def";
import type { ExportDataResult } from "../adapter/export-request";
import type { ExportDataOptions, GridApi } from "../grid/grid-api";
import { createGrid } from "../grid/create-grid";
import { deferredLive } from "../live/deferred-live";
import { encodePathKey } from "../group-tree/path-key";
import { Sel } from "../selection/sel";
import { materialiseSelection } from "../selection/materialise";
import { blockExport } from "./block-export";
import {
  exportServer,
  gridOn,
  itemColumns,
  itemsOf,
  parseCsv,
  type Item,
  type ServerOptions,
} from "./export-server.harness";

type File = Extract<ExportDataResult, { kind: "download" }>;
const fileOf = async (
  grid: GridApi<Item>,
  options: Partial<ExportDataOptions<Item>> = {},
): Promise<File & { table: string[][] }> => {
  const result = await grid.exportData({ format: "csv", ...options });
  if (!result.ok) throw new Error(`${result.error.kind}: ${result.error.message}`);
  if (result.value.kind !== "download") throw new Error("a job");
  const table = parseCsv(result.value.content as string, options.csv?.delimiter);
  return { ...result.value, table: table.slice(1) };
};
const errorOf = async (grid: GridApi<Item>, options: Partial<ExportDataOptions<Item>> = {}) => {
  const result = await grid.exportData({ format: "csv", ...options });
  return result.ok ? "a file" : `${result.error.kind}: ${result.error.message}`;
};
const setup = async (count: number, options: ServerOptions = {}, more = {}) => {
  const server = exportServer(itemsOf(count), options);
  return { server, ...(await gridOn(server, more)) };
};
const idsOf = (table: readonly string[][]) => table.map(([id]) => id);

describe("T-EX-02 real values", () => {
  it("has decimal strings as they are, ISO dates, labels, and exportValue where a column has one", async () => {
    const { grid } = await setup(
      3,
      {},
      {
        columns: [{ id: "status", enumLabels: { open: "To do", closed: "Done" } }],
      },
    );
    const { content, rowCount, columnIds } = await fileOf(grid);
    expect(content).toBe(
      [
        "Reference,Payee,Amount,Currency,Status,Booked",
        "r0,Payee 0,1000.00,GBP,To do,2026-01-01",
        "r1,Payee 1,-1001.01,EUR,Done,2026-01-02",
        "r2,Payee 2,1002.02,USD,Done,2026-01-03",
      ].join("\r\n"),
    );
    expect(rowCount).toBe(3);
    expect(columnIds).toEqual(["id", "payee", "amount", "ccy", "status", "booked"]);
  });

  it("writes the day of a Date that the grid shows, and its time when that is shown too", async () => {
    const when = new Date(Date.UTC(2026, 2, 1, 23, 30));
    const columns: ColumnDef<Item>[] = [
      { id: "id", field: "id", type: "string" },
      ...["local", "tokyo", "time", "epoch"].map((id): ColumnDef<Item> => ({
        id,
        field: "booked",
        type: "date",
        exportValue: () => when,
      })),
      { id: "broken", field: "booked", type: "date", exportValue: () => new Date(NaN) },
    ];
    const { grid } = await setup(
      1,
      { columns },
      {
        columns: [
          { id: "tokyo", dateFormat: { timeZone: "Asia/Tokyo" } },
          { id: "time", dateFormat: { dateStyle: "short", timeStyle: "short" } },
        ],
      },
    );
    const local = `${when.getFullYear()}-${String(when.getMonth() + 1).padStart(2, "0")}-${String(when.getDate()).padStart(2, "0")}`;
    expect((await fileOf(grid)).table).toEqual([
      ["r0", local, "2026-03-02", "2026-03-01T23:30:00.000Z", local, ""],
    ]);
  });
});

describe("T-EX-03 the formula guard touches text, never an amount", () => {
  it("quotes text that a sheet would run, in cells and headers", async () => {
    const rows = itemsOf(6).map((row, i) => ({
      ...row,
      payee: ["=1+1", "+44 20", "-5", "@x", "\tx", "\rx"][i]!,
    }));
    const server = exportServer(rows);
    const { grid } = await gridOn(server, { columns: [{ id: "payee", header: "=payee" }] });
    const { table, content } = await fileOf(grid);
    expect(table.map((row) => row[1])).toEqual(["'=1+1", "'+44 20", "'-5", "'@x", "'\tx", "'\rx"]);
    expect(table.map((row) => row[2])).toEqual(rows.map(({ amount }) => amount));
    expect((content as string).startsWith("Reference,'=payee,")).toBe(true);
  });

  it("guards what is no amount, also in a column of amounts, and no amount of a derived column", async () => {
    const amounts = ["-1234.50", '=HYPERLINK("x")', "-1+cmd|' /C calc'!A0", "+5"];
    const columns: ColumnDef<Item>[] = [
      ...itemColumns,
      { id: "variance", type: "custom", exportValue: (row) => row.amount },
    ];
    const rows = itemsOf(4).map((row, i) => ({ ...row, amount: amounts[i]! }));
    const { grid } = await gridOn(exportServer(rows, { columns }));
    const { table } = await fileOf(grid, { columns: ["amount", "variance"] });
    const safe = ["-1234.50", '\'=HYPERLINK("x")', "'-1+cmd|' /C calc'!A0"];
    expect(table.slice(0, 3)).toEqual(safe.map((text) => [text, text]));
    // A `custom` column can have anything: there a plus is as likely the start of a phone number.
    expect(table[3]).toEqual(["+5", "'+5"]);
  });
});

describe("T-EX-04 CSV", () => {
  it("quotes by RFC 4180, with a delimiter, a line end and a mark of the caller", async () => {
    const payees = ['a "b"', "a;b", "a\r\nb", "a,b"];
    const rows = itemsOf(4).map((row, i) => ({ ...row, payee: payees[i]! }));
    const { grid } = await gridOn(exportServer(rows));
    const columns = ["payee", "id"];
    const plain = await fileOf(grid, { columns });
    expect(plain.content).toBe(
      'Payee,Reference\r\n"a ""b""",r0\r\na;b,r1\r\n"a\r\nb",r2\r\n"a,b",r3',
    );
    const own = await fileOf(grid, { columns, csv: { delimiter: ";", bom: true, newline: "\n" } });
    expect(own.content).toBe('\uFEFFPayee;Reference\n"a ""b""";r0\n"a;b";r1\n"a\r\nb";r2\na,b;r3');
  });
});

describe("T-EX-06 columns and order", () => {
  it("has what is shown, in display order, pinned first, without actions and markers", async () => {
    const columns: ColumnDef<Item>[] = [
      { id: "mark", field: "id", type: "string", system: true },
      ...itemColumns,
    ];
    const { grid } = await setup(
      2,
      { columns },
      {
        columns: [
          { id: "double", type: "custom", header: "Twice", valueGetter: (r: Item) => r.id + r.id },
        ],
      },
    );
    grid.setColumnPinning("ccy", "start");
    grid.setColumnPinning("id", "end");
    grid.setColumnVisibility("booked", false);
    grid.setColumnOrder([
      "mark",
      "actions",
      "status",
      "amount",
      "payee",
      "id",
      "ccy",
      "booked",
      "double",
    ]);
    const shown = await fileOf(grid);
    expect(shown.columnIds).toEqual(["ccy", "status", "amount", "payee", "double", "id"]);
    expect(shown.table[1]).toEqual(["EUR", "closed", "-1001.01", "Payee 1", "r1r1", "r1"]);
    expect((await fileOf(grid, { columns: "all" })).columnIds).toEqual([
      ...shown.columnIds!,
      "booked",
    ]);
    expect((await fileOf(grid, { columns: ["booked", "id"] })).table[0]).toEqual([
      "2026-01-01",
      "r0",
    ]);
    expect(await errorOf(grid, { columns: ["id", "actions"] })).toContain(
      '"actions" has no values',
    );
  });

  for (const sorted of [true, false]) {
    it(`has the rows in the order of their groups, and nothing else (sorted: ${sorted})`, async () => {
      const server = exportServer(itemsOf(60));
      const { grid, drain } = await gridOn(server);
      grid.setGroupBy([{ field: "status", direction: "desc" }, { field: "ccy" }]);
      if (sorted) grid.setSort([{ field: "payee", direction: "desc" }]);
      await drain();
      const by = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
      const expected = [...server.rows()].sort(
        (a, b) => by(b.status, a.status) || by(a.ccy, b.ccy) || (sorted ? by(b.payee, a.payee) : 0),
      );
      const { table, rowCount } = await fileOf(grid);
      expect(idsOf(table)).toEqual(expected.map(({ id }) => id));
      expect(rowCount).toBe(60);
    });
  }

  it("has the pinned rows when asked, and display text with `formatted`", async () => {
    const { grid } = await setup(
      2,
      {},
      {
        pinnedTop: [{ ...itemsOf(1)[0]!, id: "top" }],
        columns: [{ id: "amount", numberFormat: { minimumFractionDigits: 2 } }],
      },
    );
    expect(idsOf((await fileOf(grid)).table)).toEqual(["r0", "r1"]);
    const { table, rowCount } = await fileOf(grid, {
      includePinned: true,
      values: "formatted",
      columns: ["id", "payee", "amount"],
    });
    expect(table.map((row) => [row[0], row[2]])).toEqual([
      ["top", "1,000.00"],
      ["r0", "1,000.00"],
      ["r1", "-1,001.01"],
    ]);
    expect(rowCount).toBe(3);
  });
});

describe("T-EX-07 nothing is cut in silence", () => {
  for (const pagination of ["offset", "cursor"] as const) {
    it(`has every row, loaded or not (${pagination})`, async () => {
      const { grid, server } = await setup(1_234, {
        pagination,
        capabilities: { maxPageSize: 80 },
      });
      const { table, rowCount } = await fileOf(grid);
      expect(idsOf(table)).toEqual(server.rows().map(({ id }) => id));
      expect(rowCount).toBe(1_234);
      expect(server.requests.length).toBeGreaterThan(15);
    });
  }

  it("fails as a whole when a block fails", async () => {
    const { grid, server } = await setup(500, { failAt: 3 });
    expect(await errorOf(grid)).toBe("network: The server is gone.");
    expect(server.requests).toHaveLength(3);
  });

  for (const [what, change] of [
    [
      "a row that moved to a block that was read",
      (rows: Item[]) => [rows[250]!, ...rows.filter((_, i) => i !== 250)],
    ],
    ["a row that came", (rows: Item[]) => [{ ...rows[0]!, id: "new" }, ...rows]],
    ["a row that went", (rows: Item[]) => rows.slice(1)],
  ] as const) {
    it(`reads again after ${what}, although nobody said so`, async () => {
      const { grid, server } = await setup(300, {
        afterRead: (n) => void (n === 1 && server.set(change(server.rows()))),
      });
      expect(idsOf((await fileOf(grid)).table)).toEqual(server.rows().map(({ id }) => id));
    });
  }

  it("reads again when a change outdates a cursor, and fails when it is the server that fails", async () => {
    const { grid, server } = await setup(300, {
      pagination: "cursor",
      afterRead: (n) => void (n === 1 && server.set(server.rows().slice(1))),
    });
    expect((await fileOf(grid)).rowCount).toBe(299);
    const broken = await setup(300, { pagination: "cursor", failAt: 2 });
    expect(await errorOf(broken.grid)).toBe("network: The server is gone.");
  });

  it("gives no file when the server counts more rows than it sends", async () => {
    const { server } = await setup(150);
    const { grid } = await gridOn({
      adapter: {
        ...server.adapter,
        async getRows(query, ctx) {
          const answer = await server.adapter.getRows(query, ctx);
          return answer.ok ? { ...answer, value: { ...answer.value, totalCount: 151 } } : answer;
        },
      },
    });
    expect(await errorOf(grid)).toBe("adapter: The rows changed meanwhile.");
  });

  it("says so when the rows do not come to rest", async () => {
    const { grid, server } = await setup(300, {
      afterRead: (n) => server.set([{ ...server.rows()[0]!, id: `new${n}` }, ...server.rows()]),
    });
    expect(await errorOf(grid)).toBe("adapter: The rows changed meanwhile.");
  });

  it("has the values of one moment: a transfer between two rows is in it, or is not", async () => {
    const { grid, server } = await setup(300, {
      afterRead(n) {
        // The first block has been read, the last one has not.
        if (n !== 1) return;
        server.update("r1", "amount", "0.00");
        server.update("r299", "amount", "-2300.00");
      },
    });
    const { table } = await fileOf(grid);
    expect(table.map((row) => row[2])).toEqual(server.rows().map(({ amount }) => amount));
    // Only the rows that were named are read again.
    const ids = server.requests.at(-1)!.query.filter;
    expect(ids).toEqual({ kind: "id-in", ids: ["r1", "r299"] });
  });

  it("starts again after a refresh, and gives up when the view changes", async () => {
    const refreshed = await setup(300, {
      afterRead: (n) => void (n === 2 && refreshed.grid.refresh()),
    });
    expect((await fileOf(refreshed.grid)).rowCount).toBe(300);
    expect(refreshed.server.requests.length).toBeGreaterThanOrEqual(6);

    const other = exportServer(itemsOf(3));
    for (const act of [
      (grid: GridApi<Item>) => grid.setSort([{ field: "payee", direction: "asc" }]),
      (grid: GridApi<Item>) =>
        grid.setFilter({ kind: "predicate", predicate: { field: "ccy", op: "eq", value: "GBP" } }),
      (grid: GridApi<Item>) => grid.setGroupBy([{ field: "ccy" }]),
      (grid: GridApi<Item>) => grid.setAdapter(other.adapter),
      (grid: GridApi<Item>) => grid.stop(),
    ]) {
      const { grid, server } = await setup(300, { afterRead: (n) => void (n === 1 && act(grid)) });
      expect(await errorOf(grid)).toBe("aborted: The view changed during the export.");
      expect(server.requests).toHaveLength(1);
    }
  });

  it("does not mind other columns, a scroll or a selection meanwhile", async () => {
    const { grid } = await setup(300, {
      afterRead(n) {
        if (n !== 1) return;
        grid.setColumnVisibility("payee", false);
        grid.setViewport({ scrollTop: 4_000 });
        grid.selectRows(["r5"]);
      },
    });
    const { rowCount, columnIds } = await fileOf(grid);
    expect([rowCount, columnIds!.includes("payee")]).toEqual([300, true]);
  });

  it("says that the file is newer than the screen while live changes wait", async () => {
    const { grid, server } = await setup(150, {}, { live: deferredLive() });
    expect((await fileOf(grid)).newerThanScreen).toBeUndefined();
    server.update("r2", "payee", "New name");
    const { newerThanScreen, table } = await fileOf(grid);
    expect(newerThanScreen).toBe(true);
    expect(table[2]![1]).toBe("New name");
    expect(grid.getRow("r2")!.payee).toBe("Payee 2");
    expect((await fileOf(grid, { scope: "loaded" })).newerThanScreen).toBeUndefined();
  });
});

describe("T-EX-07 a selection: the rows that an action would get", () => {
  const eur = { kind: "predicate", predicate: { field: "ccy", op: "eq", value: "EUR" } } as const;
  for (const [what, select] of [
    ["ticked rows", (g: GridApi<Item>) => g.selectRows(["r250", "r3", "r120"])],
    ["all", (g: GridApi<Item>) => void g.selectAllMatching()],
    [
      "all but two",
      (g: GridApi<Item>) => {
        g.selectAllMatching();
        g.deselectRows(["r1", "r250"]);
      },
    ],
    [
      "ticked rows that the filter hides",
      (g: GridApi<Item>) => {
        g.selectRows(["r0", "r1", "r2"]);
        g.setFilter(eur);
      },
    ],
    [
      "all of a filter, and a row besides",
      (g: GridApi<Item>) => {
        g.setFilter(eur);
        g.selectAllMatching();
        g.selectRows(["r0"]);
      },
    ],
    [
      "many ticked rows",
      (g: GridApi<Item>) =>
        g.selectRows(
          itemsOf(290)
            .map(({ id }) => id)
            .reverse(),
        ),
    ],
  ] as const) {
    it(what, async () => {
      const { grid, drain } = await setup(300);
      grid.setSort([{ field: "id", direction: "asc" }]);
      select(grid);
      await drain();
      const action = await materialiseSelection(grid, { limit: 1_000 });
      if (action.status !== "ready") throw new Error(action.status);
      const { table, rowCount, missingRowIds } = await fileOf(grid, { scope: "selection" });
      expect(idsOf(table)).toEqual(action.rows.map(({ id }) => id).sort());
      expect([rowCount, missingRowIds]).toEqual([action.rows.length, undefined]);
    });
  }

  it("whole groups, in group order", async () => {
    const { grid, drain } = await setup(90);
    grid.setGroupBy([{ field: "ccy" }]);
    await drain();
    const { scope } = grid.getSelection();
    const node = (value: string) => {
      const path = [{ field: "ccy" as const, value }];
      return { path, pathKey: encodePathKey(path), rowCount: 30, dataVersion: 0 };
    };
    const usd = Sel.setGroup(Sel.empty<Item>(scope, ["ccy"]), node("USD"), "all");
    grid.setSelection(Sel.setGroup(usd, node("EUR"), "all"));
    const { table } = await fileOf(grid, { scope: "selection" });
    expect(table.map((row) => row[3])).toEqual([
      ...Array(30).fill("EUR"),
      ...Array(30).fill("USD"),
    ]);
  });

  it("T-EX-21 refuses to export nothing, before any request", async () => {
    const { grid, server } = await setup(30, { capabilities: { exportFormats: ["csv"] } });
    const exportRows = vi.fn();
    const forServer = await gridOn({ adapter: { ...server.adapter, exportRows } });
    for (const target of [grid, forServer.grid]) {
      expect(await errorOf(target, { scope: "selection" })).toBe("validation: No row is selected.");
    }
    expect([server.requests.length, exportRows.mock.calls.length]).toEqual([0, 0]);
    // An adapter that is asked by itself has no rows for it, not all of them.
    const direct = await server.inner.exportRows({ scope: "selection", format: "csv" });
    expect(direct.ok && direct.value.split("\r\n")).toHaveLength(1);
  });

  it("names ticked rows that are gone", async () => {
    const { grid, server } = await setup(30);
    grid.selectRows(["r1", "r2"]);
    server.set(server.rows().filter(({ id }) => id !== "r1"));
    const file = await fileOf(grid, { scope: "selection" });
    expect([idsOf(file.table), file.missingRowIds]).toEqual([["r2"], ["r1"]]);
    // As after an action (E-57).
    expect([...grid.getSelection().include.keys()]).toEqual(["r2"]);
  });
});

describe("T-EX-10 reading in blocks", () => {
  afterEach(() => vi.restoreAllMocks());

  it("asks one block after the other, as aux:export, and tells the progress", async () => {
    const { grid, server } = await setup(250);
    const seen: string[] = [];
    grid.diagnostics.subscribe((event) => {
      if ("phase" in event && event.phase === "start") {
        seen.push(`${event.reason.kind}:${event.priority}`);
      }
    });
    const progress: unknown[] = [];
    await fileOf(grid, { onProgress: (p) => progress.push(p) });
    expect(seen).toEqual(Array(3).fill("aux:aux"));
    expect(server.requests.map(({ op }) => op)).toEqual(Array(3).fill("export"));
    expect(progress).toEqual([100, 199, 250].map((exported) => ({ exported, total: 250 })));
  });

  it("stops its requests when it is given up", async () => {
    const abort = new AbortController();
    const { grid, server } = await setup(500, {
      afterRead: (n) => void (n === 2 && abort.abort()),
    });
    expect(await errorOf(grid, { signal: abort.signal })).toBe("aborted: The export was aborted.");
    expect(server.requests).toHaveLength(2);
    expect(server.requests[1]!.signal!.aborted).toBe(true);
    expect(await errorOf(grid, { signal: abort.signal })).toContain("aborted");
  });

  it("lets others work while it writes", async () => {
    // Each value takes a while: 400 rows are about 200 ms of work.
    const columns: ColumnDef<Item>[] = [
      {
        id: "slow",
        field: "id",
        type: "string",
        exportValue(row) {
          const end = performance.now() + 0.5;
          while (performance.now() < end);
          return row.id;
        },
      },
    ];
    const { grid } = await setup(400, { columns });
    let turns = 0;
    const timer = setInterval(() => (turns += 1), 0);
    await fileOf(grid);
    clearInterval(timer);
    expect(turns).toBeGreaterThan(4);
  });

  it("lets others work while an adapter answers from memory", async () => {
    const rows = itemsOf(30_000);
    const { grid } = await gridOn(exportServer(rows));
    grid.selectRows(rows.slice(0, 10_000).map(({ id }) => id));
    let turns = 0;
    let isReading = true;
    const timer = setInterval(() => (turns += isReading ? 1 : 0), 0);
    await fileOf(grid, {
      scope: "selection",
      onProgress: ({ exported }) => (isReading = exported < 10_000),
    });
    clearInterval(timer);
    expect(turns).toBeGreaterThan(2);
  });

  it("gives `buildContent` the rows, and says when a callback throws", async () => {
    const { grid } = await setup(150);
    const buildContent = vi.fn(
      ({ rows, header, rawValues }) => `${rows.length} ${header[0]} ${rawValues[1][2]}`,
    );
    const file = await grid.exportData({ format: "xlsx", buildContent });
    expect(file).toMatchObject({
      ok: true,
      value: { content: "150 Reference -1001.01", rowCount: 150 },
    });
    expect(await errorOf(grid, { format: "xlsx" })).toContain("needs buildContent");
    buildContent.mockImplementation(() => {
      throw new Error("no memory");
    });
    expect(await errorOf(grid, { format: "xlsx", buildContent })).toContain("no memory");
  });

  it("leaves the file to a server that can make it, with the columns on screen", async () => {
    const server = exportServer(itemsOf(5), { capabilities: { exportFormats: ["csv"] } });
    const exportRows = vi.fn(async () => ({
      ok: true as const,
      value: {
        kind: "job" as const,
        status: "queued" as const,
        jobId: "7",
        omitsHiddenRows: true as const,
      },
    }));
    const { grid } = await gridOn({ adapter: { ...server.adapter, exportRows } });
    grid.setColumnVisibility("payee", false);
    expect(await grid.exportData({ format: "csv" })).toEqual({
      ok: true,
      value: {
        kind: "job",
        status: "queued",
        jobId: "7",
        omitsHiddenRows: true,
        format: "csv",
        rowCount: -1,
      },
    });
    expect(exportRows).toHaveBeenCalledWith(
      expect.objectContaining({ columns: ["id", "amount", "ccy", "status", "booked"] }),
      expect.anything(),
    );
    expect(server.requests).toHaveLength(0);
  });

  it("without the option, and without a selection, it says which option is missing", async () => {
    const { adapter } = exportServer(itemsOf(5));
    const bare = createGrid<Item>({ adapter, getRowId: (r) => r.id });
    expect(await errorOf(bare)).toContain("exporter: blockExport()");
    expect(await errorOf(bare, { scope: "loaded", columns: ["id"] })).toContain("blockExport()");
    const grid = createGrid<Item>({ adapter, getRowId: (r) => r.id, exporter: blockExport() });
    expect(await errorOf(grid)).toContain("selection: scopedSelection()");
    bare.destroy();
    grid.destroy();
    expect(await errorOf(grid)).toContain("selection");
  });
});
