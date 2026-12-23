/** The way back of copied text, and saves while a file is read (review of P8-d1). */
import { describe, expect, it } from "vitest";
import {
  blockExport,
  createGrid,
  defaultInMemoryCapabilities,
  ok,
  scopedSelection,
  type Adapter,
  type ColumnDef,
  type LivePatch,
  type Query,
} from "@bmesh/core";
import { createEditChannel } from "./cell/edit-channel";
import { parsePasteGrid } from "./paste";

const context = {
  columns: [
    { id: "name", kind: "text" },
    { id: "amount", kind: "money" },
  ],
  startColumnId: "name",
};
describe("T-EX-17 paste", () => {
  it("keeps each line of a sheet a row, when a text starts and another one ends with a quote", () => {
    const text = '"Large" pipe\t1.00\n"5 inch\t2.00\nabc\t3.00\n7"\t4.00';
    const { rows, errors } = parsePasteGrid(text, { ...context, locale: "en-GB" } as never);
    expect({ rows: rows.length, errors }).toEqual({ rows: 4, errors: [] }); // 72a790e3: 4 rows
  });
  it("reads the same characters from another program by the locale", () => {
    const { rows } = parsePasteGrid("Rent\t1.234", { ...context, locale: "de-DE" } as never);
    expect(rows).toEqual([["Rent", "1234"]]);
  });

  const read = (text: string) =>
    parsePasteGrid(text, { ...context, locale: "en-GB" } as never).rows;
  it("reads a cell of several lines as a sheet writes it, and leaves each line a row in doubt", () => {
    // Excel: CR LF after each row, LF inside a cell.
    expect(read('"one\ntwo"\r\nthree\r\n')).toEqual([["one\ntwo"], ["three"]]);
    // Two columns only when the quoted cell is one.
    expect(read('"one\ntwo"\t1.00\nthree\t2.00')).toEqual([
      ["one\ntwo", "1.00"],
      ["three", "2.00"],
    ]);
    // Nothing tells: as many rows as lines.
    expect(read('"5 inch\nabc\n7"')).toEqual([['"5 inch'], ["abc"], ['7"']]);
    expect(read('"5 inch\r\nabc\r\n7"\r\n')).toEqual([['"5 inch'], ["abc"], ['7"']]);
    expect(read('"5 inch\t1.00\r\n7"\t2.00\r\n')).toEqual([
      ['"5 inch', "1.00"],
      ['7"', "2.00"],
    ]);
  });
});

describe("T-EX-18 saves", () => {
  it("two saves on their way: the file is of before both, or after both", async () => {
    interface R {
      id: string;
      amount: string;
    }
    let rows: R[] = Array.from({ length: 300 }, (_, i) => ({ id: `r${i}`, amount: `${i}.00` }));
    const cols: ColumnDef<R>[] = [
      { id: "id", field: "id", type: "string" },
      { id: "amount", field: "amount", type: "currency" } as never,
    ];
    const channel = createEditChannel<R>();
    let n = 0;
    let answerSaves = (): void => {};
    const adapter: Adapter<R> = {
      columns: cols,
      capabilities: defaultInMemoryCapabilities(),
      async getRows(q: Query<R>, ctx) {
        const { offset, limit } = q.range as { offset: number; limit: number };
        const ids = q.filter?.kind === "id-in" ? new Set(q.filter.ids) : undefined;
        const all = ids ? rows.filter((r) => ids.has(r.id)) : rows;
        const page = all.slice(offset, offset + limit);
        if (ctx?.reason?.kind === "aux" && (n += 1) === 1) {
          const before = rows;
          rows = rows.map((r) =>
            r.id === "r1"
              ? { ...r, amount: "0.00" }
              : r.id === "r299"
                ? { ...r, amount: "300.00" }
                : r,
          );
          answerSaves = () =>
            channel.push(
              ["r1", "r299"].map(
                (id) =>
                  ({
                    kind: "row-update",
                    rowId: id,
                    row: rows.find((r) => r.id === id)!,
                    previousRow: before.find((r) => r.id === id)!,
                  }) as LivePatch<R>,
              ),
            );
        }
        if (n === 2) answerSaves(); // the answers of both saves come while it reads
        return ok({ kind: "flat", rows: page, totalCount: all.length }) as never;
      },
    };
    const grid = createGrid<R>({
      adapter: channel.connect(adapter),
      getRowId: (r) => r.id,
      selection: scopedSelection(),
      exporter: blockExport({ blockSize: 100 }),
    });
    await new Promise((r) => setTimeout(r, 30));
    const file = await grid.exportData({ format: "csv" });
    if (!file.ok) throw new Error(file.error.message);
    const lines = (file.value.content as string).split("\r\n");
    expect([lines[2], lines[300]]).toEqual(["r1,0.00", "r299,300.00"]);
  });
});
