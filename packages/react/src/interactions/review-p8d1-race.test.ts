/** Adversarial review of P8-d1: copies that overtake each other, against a clipboard that takes a moment. */
import { afterEach, expect, it, vi } from "vitest";
import {
  createGrid,
  InMemoryAdapter,
  scopedSelection,
  type Adapter,
  type ColumnDef,
} from "@bmesh/core";
import { cellCopy } from "./cell-copy";

interface Row {
  id: string;
}
const columns: ColumnDef<Row>[] = [{ id: "id", field: "id", type: "string" }];
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
afterEach(() => vi.unstubAllGlobals());

it("the last copy is on the clipboard, and an older one does not say `copied`", async () => {
  let clipboard = "";
  const ClipboardItem = class {
    constructor(readonly data: Record<string, Promise<Blob>>) {}
  };
  vi.stubGlobal("ClipboardItem", ClipboardItem);
  vi.stubGlobal("navigator", {
    clipboard: {
      async write([item]: InstanceType<typeof ClipboardItem>[]) {
        const text = await (await item!.data["text/plain"]!).text();
        await pause(40);
        clipboard = text;
      },
      writeText: async (text: string) => void (clipboard = text),
    },
  });
  const rows = Array.from({ length: 3_000 }, (_, i) => ({ id: `r${i}` }));
  const inner = new InMemoryAdapter<Row>({ rows, columns, getRowId: (r) => r.id });
  const adapter = {
    capabilities: inner.capabilities,
    columns,
    getRows: inner.getRows.bind(inner),
  } as Adapter<Row>;
  const api = createGrid<Row>({
    adapter,
    getRowId: (r) => r.id,
    selection: scopedSelection(),
    copier: cellCopy(),
    initialViewport: { containerHeight: 320 },
  });
  await pause(60);
  api.setCellRanges([
    { anchor: { rowId: "r0", columnId: "id" }, focus: { rowId: "r2", columnId: "id" } },
  ]);
  api.setViewport({ scrollTop: 32 * 2_800 });
  await pause(120);
  const far = api
    .getSnapshot()
    .rows.flatMap((r) => (r.kind === "data" ? [r.rowId] : []))
    .at(-1)!;
  api.setCellRanges([
    { anchor: { rowId: "r0", columnId: "id" }, focus: { rowId: far, columnId: "id" } },
  ]);
  let isRead = false;
  const first = api.copyCells!({
    onProgress: ({ read, total }) => void (isRead ||= read === total),
  });
  while (!isRead) await pause(1);
  await pause(15); // the rows are read; the clipboard is being written
  api.setCellRanges([
    { anchor: { rowId: far, columnId: "id" }, focus: { rowId: far, columnId: "id" } },
  ]);
  const second = await api.copyCells!();
  const firstResult = await first;
  await pause(60);
  expect({
    first: firstResult.outcome,
    second: second.outcome,
    clipboard: clipboard.slice(0, 20),
  }).toEqual({ first: "aborted", second: "copied", clipboard: far });
});
